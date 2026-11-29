/**
 * The HTTP server: dispatch, limits, headers. Routes are in routes.ts. Plain `node:http`, with
 * no dependencies, so it can run for years without updates.
 *
 * TLS is terminated in front (Caddy or Tailscale, ../deploy/). Without it models stay sealed,
 * but session tokens and traffic shape would be exposed, so the deploy files always add it.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { ErrorBody } from '../protocol/wire.ts';
import { Auth, HttpError } from './auth.ts';
import { clock } from './clock.ts';
import {
  COMMENTS_PER_MINUTE,
  EDIT_BURST,
  EDIT_RATE,
  LINK_REQUESTS_PER_MINUTE,
  RateLimiter,
  REGISTRATIONS_PER_DAY,
} from './limits.ts';
import { Live } from './live.ts';
import { log, network } from './log.ts';
import { metrics } from './metrics.ts';
import { requireMirror } from './mirror.ts';
import { ops } from './ops.ts';
import { Presence } from './presence.ts';
import { Refs } from './refs.ts';
import { Conflict, routes, VERSION } from './routes.ts';
import { Space } from './space.ts';
import type { Store } from './store.ts';
import { MAX_INVITE_DAYS, MAX_INVITE_USES, Vaults } from './vaults.ts';
import { MAX_VIEW_DAYS, Views } from './views.ts';
import { attachLiveSocket } from './ws.ts';

export { VERSION } from './routes.ts';

export interface ServerOptions {
  store: Store;
  /** Lets a new user register without an invite. Unset means invites only. */
  enrollmentCode?: string;
  /**
   * Anyone may make an account, without a code or an invite; at most `REGISTRATIONS_PER_DAY` from
   * one address a day. Room per person comes from space.ts.
   */
  openRegistration?: boolean;
  /** Other origins the app may be served from, for CORS (the desktop app, a dev server). */
  allowedOrigins?: readonly string[];
  /** Largest object accepted, in bytes. The client chunks below this. */
  maxObjectBytes?: number;
  /** Bytes of sealed objects one vault may hold until `space.json` says otherwise. Unset means no limit. */
  quotaBytes?: number;
  /** Requests per minute per address before login routes answer 429. */
  publicRateLimit?: number;
  /**
   * Take the caller's address from `X-Forwarded-For`. Only behind a proxy that sets it,
   * like the Caddy in ../deploy; otherwise anyone could pick their own address and the
   * rate limit would mean nothing.
   */
  trustProxy?: boolean;
  /** Lets a mirror server copy everything (mirror.ts). Unset means no mirror can. */
  mirrorToken?: string;
  /** Lets `/metrics` be read from elsewhere with this token; unset means this machine only. */
  metricsToken?: string;
  /** Turns on the test routes (ops.ts). main.ts allows it only on this machine. */
  testMode?: boolean;
  /** How long a live socket may take to log in (ws.ts); shorter only in tests. */
  liveAuthMs?: number;
}

const HEADERS_MS = 20_000;
/** Far above what a household or a team opens, each device holding one long poll per project. */
const MAX_CONNECTIONS = 4096;

export function createSyncServer(options: ServerOptions) {
  const { store } = options;
  const auth = new Auth(store);
  const space = new Space(store, options.quotaBytes ?? null);
  const vaults = new Vaults(store, space);
  const registrations = new DailyCounter(REGISTRATIONS_PER_DAY);
  const refs = new Refs(store, vaults);
  const live = new Live(store);
  const table = routes({
    store,
    auth,
    vaults,
    refs,
    views: new Views(vaults),
    presence: new Presence(),
    live,
    enrollmentCode: options.enrollmentCode,
    openRegistration: options.openRegistration === true,
    mayRegister: (req) => registrations.allow(address(req, options.trustProxy === true)),
    comments: new RateLimiter(COMMENTS_PER_MINUTE),
    serverInfo: async () => {
      const room = (await space.read()).default;
      return {
        version: VERSION,
        open: options.openRegistration === true,
        limits: {
          editsPerSecond: EDIT_RATE,
          editBurst: EDIT_BURST,
          commentsPerMinute: COMMENTS_PER_MINUTE,
          accountsPerDay: REGISTRATIONS_PER_DAY,
          projectMb:
            room.vaultMb ??
            (options.quotaBytes === undefined ? null : Math.round(options.quotaBytes / 1_048_576)),
          projectsPerPerson: room.vaults,
          inviteDays: MAX_INVITE_DAYS,
          inviteUses: MAX_INVITE_USES,
          viewLinkDays: MAX_VIEW_DAYS,
        },
      };
    },
    maxObjectBytes: options.maxObjectBytes ?? 16 * 1024 * 1024,
    json,
    raw,
  });
  const limiter = new RateLimiter(options.publicRateLimit ?? 60);
  const linkLimiter = new RateLimiter(LINK_REQUESTS_PER_MINUTE);

  const server = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    cors(req, res, options.allowedOrigins ?? []);
    if (req.method === 'OPTIONS') return void res.writeHead(204).end();
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    // The first segment after /v1/ names the area (auth, vaults, live); never an id.
    const area = path.startsWith('/v1/') ? (path.split('/')[2] ?? '') : 'other';
    res.on('finish', () =>
      metrics.requests.inc({
        area: /^[a-z-]+$/.test(area) ? area : 'other',
        status: String(res.statusCode),
      }),
    );
    try {
      if (await ops(req, res, path, options)) return;
      if (!path.startsWith('/v1/'))
        throw new HttpError(404, 'Nothing here. Open this server from Bezier.');
      for (const [method, pattern, handler, access] of table) {
        const match = req.method === method ? pattern.exec(path) : null;
        if (match === null) continue;
        let user = '';
        if (access === 'public') {
          // Only public routes are rate-limited; that is where guessing happens.
          const from = address(req, options.trustProxy === true);
          if (!limiter.allow(from)) {
            metrics.limited.inc({ key: 'address' });
            log('rate-limit', { result: 'block', ip: from });
            throw new HttpError(429, 'Too many attempts. Wait a minute and try again.');
          }
        } else if (access === 'mirror') {
          await requireMirror(req.headers.authorization, options.mirrorToken);
        } else {
          const view = req.headers['x-bezier-view'];
          // A link's header is `<vault>.<token>`: the vault is checked against the route's,
          // so a link to one vault never reads another.
          const byLink =
            access === 'view' &&
            typeof view === 'string' &&
            req.headers.authorization === undefined;
          if (byLink && !linkLimiter.allow(address(req, options.trustProxy === true))) {
            metrics.limited.inc({ key: 'link' });
            throw new HttpError(429, 'Too many requests with this link. Wait a minute.');
          }
          user = byLink ? `view:${view}` : await auth.require(req.headers.authorization);
        }
        const answer = await handler(req, match.slice(1), user);
        if (area === 'auth' && path.endsWith('/session')) {
          metrics.logins.inc({ result: 'ok' });
          log('auth', { result: 'ok', ip: network(address(req, options.trustProxy === true)) });
        }
        return send(res, 200, answer);
      }
      throw new HttpError(404, 'Nothing here.');
    } catch (error) {
      if (error instanceof Conflict) return send(res, 409, { current: error.current });
      if (error instanceof HttpError) {
        if (area === 'auth' && path.endsWith('/session') && error.status === 401) {
          metrics.logins.inc({ result: 'fail' });
          // The full address, for a ban tool watching failed logins.
          log('auth', { result: 'fail', code: 401, ip: address(req, options.trustProxy === true) });
        }
        const body: ErrorBody = { message: error.message };
        if (error.detail !== undefined) body.detail = error.detail;
        return send(res, error.status, body);
      }
      // The client gets a message; the stack goes to the log.
      log(
        'error',
        { area, message: error instanceof Error ? error.message : String(error) },
        'error',
      );
      if (error instanceof Error && error.stack !== undefined) console.error(error.stack);
      return send(res, 500, { message: 'The server ran into a problem. Your data is unchanged.' });
    }
  });
  // A connection that dawdles over its headers, or too many at once, must not hold the server.
  server.headersTimeout = HEADERS_MS;
  server.maxConnections = MAX_CONNECTIONS;
  const closeSockets = attachLiveSocket(server, {
    auth,
    vaults,
    live,
    allowedOrigins: options.allowedOrigins ?? [],
    address: (req) => address(req, options.trustProxy === true),
    ...(options.liveAuthMs === undefined ? {} : { authMs: options.liveAuthMs }),
  });
  // Upgraded sockets are not closed by `server.close`, which would then wait for them forever.
  const closeServer = server.close.bind(server);
  server.close = ((callback?: (error?: Error) => void) => {
    closeSockets();
    return closeServer(callback);
  }) as typeof server.close;
  server.on('connection', (socket) => {
    metrics.connections += 1;
    socket.once('close', () => {
      metrics.connections -= 1;
    });
  });
  return server;
}

/** Counts per key within a UTC day; a new day starts everyone at zero. */
class DailyCounter {
  readonly #limit: number;
  #day = 0;
  readonly #counts = new Map<string, number>();

  constructor(limit: number) {
    this.#limit = limit;
  }

  allow(key: string): boolean {
    const day = Math.floor(clock.now() / 86_400_000);
    if (day !== this.#day) {
      this.#day = day;
      this.#counts.clear();
    }
    const count = (this.#counts.get(key) ?? 0) + 1;
    this.#counts.set(key, count);
    return count <= this.#limit;
  }
}

function address(req: IncomingMessage, trustProxy: boolean): string {
  const forwarded = req.headers['x-forwarded-for'];
  // The last entry is the one the trusted proxy wrote; anything before it the caller could send.
  if (trustProxy && typeof forwarded === 'string') {
    return forwarded.split(',').at(-1)?.trim() ?? '';
  }
  return req.socket.remoteAddress ?? '';
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.setHeader('Cache-Control', 'no-store');
  if (body instanceof Uint8Array) {
    res.writeHead(status, { 'Content-Type': 'application/octet-stream' }).end(body);
  } else {
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body ?? {}));
  }
}

function cors(req: IncomingMessage, res: ServerResponse, allowed: readonly string[]): void {
  const origin = req.headers.origin;
  if (origin === undefined || !(allowed.includes(origin) || allowed.includes('*'))) return;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Bezier-View');
  res.setHeader('Access-Control-Max-Age', '600');
}

async function raw(req: IncomingMessage, limit: number): Promise<Uint8Array> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) {
      throw new HttpError(413, `That is larger than this server accepts (${limit} bytes).`);
    }
    parts.push(chunk as Buffer);
  }
  return new Uint8Array(Buffer.concat(parts));
}

async function json<T>(req: IncomingMessage): Promise<T> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(await raw(req, 1024 * 1024)));
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, 'The request could not be read.', String(error));
  }
  if (parsed === null || typeof parsed !== 'object') {
    throw new HttpError(400, 'The request could not be read.');
  }
  return parsed as T;
}
