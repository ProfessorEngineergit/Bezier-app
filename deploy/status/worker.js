/**
 * status.bezier-cad.xyz: whether Bezier's services answer, checked every five minutes from
 * Cloudflare's network. It runs outside the homelab on purpose, so it can still say when the
 * homelab is down. One KV key holds the last check and sixty days of daily counts.
 *
 * Bindings (wrangler.toml): STATUS, a KV namespace. Cron: every five minutes.
 */

/** Every service people reach, in the order a person meets them. */
const SERVICES = [
  {
    id: 'website',
    name: 'Website',
    phrase: 'the website',
    what: 'bezier-cad.xyz: the product page and downloads',
    url: 'https://bezier-cad.xyz/',
    expect: (res, body) => res.status === 200 && body.includes('Bezier'),
  },
  {
    id: 'app',
    name: 'Browser app',
    phrase: 'the browser app',
    what: 'app.bezier-cad.xyz: Bezier in the browser',
    url: 'https://app.bezier-cad.xyz/',
    expect: (res) => res.status === 200,
  },
  {
    id: 'sync',
    name: 'Shared server',
    phrase: 'the shared server',
    what: 'sync.bezier-cad.xyz: shared projects and live edits',
    url: 'https://sync.bezier-cad.xyz/readyz',
    expect: (res) => res.status === 200,
  },
  {
    id: 'updates',
    name: 'Updates',
    phrase: 'the update check',
    what: 'What the app reads to offer a new version',
    url: 'https://github.com/ProfessorEngineergit/Bezier-app/releases/latest/download/latest.json',
    expect: (res, body) => res.status === 200 && body.includes('"version"'),
  },
  {
    id: 'beta',
    name: 'Beta updates',
    phrase: 'the beta update check',
    what: 'The same, for the beta switch in the app',
    url: 'https://github.com/ProfessorEngineergit/Bezier/releases/download/beta-channel/latest.json',
    expect: (res, body) => res.status === 200 && body.includes('"version"'),
  },
  {
    id: 'downloads',
    name: 'Downloads',
    phrase: 'the downloads',
    what: 'The installers on GitHub',
    url: 'https://github.com/ProfessorEngineergit/Bezier-app/releases/latest',
    expect: (res) => res.status === 200,
  },
  {
    id: 'checks',
    name: 'Code checks',
    phrase: 'Crosscheck',
    what: 'Crosscheck: checks run on changes to the code',
    url: 'https://crosscheck.bahriannovotny.space/',
    expect: (res) => res.status === 200,
  },
];

const SLOW_MS = 3000;
const TIMEOUT_MS = 10_000;
const DAYS = 60;
const KEY = 'state';
const FONT = 'https://bezier-cad.xyz/assets/archivo.woff2';
const MARK = 'https://bezier-cad.xyz/assets/mark.png';

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(record(env));
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/archivo.woff2') return asset(FONT, 'font/woff2');
    if (url.pathname === '/mark.png') return asset(MARK, 'image/png');
    if (url.pathname === '/status.json') {
      return new Response(JSON.stringify(summary(await load(env)), null, 1), {
        headers: {
          'content-type': 'application/json',
          'cache-control': 'max-age=60',
          'access-control-allow-origin': '*',
        },
      });
    }
    if (url.pathname !== '/') return new Response('Not here.', { status: 404 });
    return new Response(page(await load(env)), {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'max-age=60',
        'content-security-policy':
          "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self'",
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
      },
    });
  },
};

/** One check of one service: up, slow or down, how long it took, and why when it failed. */
async function check(service) {
  const started = Date.now();
  try {
    const res = await fetch(service.url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'user-agent': 'bezier-status (+https://status.bezier-cad.xyz)' },
      cf: { cacheTtl: 0 },
    });
    const body = await res.text();
    const ms = Date.now() - started;
    if (!service.expect(res, body)) return { state: 'down', ms, why: `answered ${res.status}` };
    return { state: ms > SLOW_MS ? 'slow' : 'up', ms };
  } catch (error) {
    const ms = Date.now() - started;
    const why = error?.name === 'TimeoutError' ? 'no answer in 10 s' : 'could not connect';
    return { state: 'down', ms, why };
  }
}

async function load(env) {
  const stored = await env.STATUS.get(KEY, 'json');
  return stored ?? { checked: null, last: {}, days: {} };
}

async function record(env) {
  const state = await load(env);
  const results = await Promise.all(SERVICES.map(check));
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  SERVICES.forEach((service, i) => {
    const result = results[i];
    // A single failed check can be the network in between; down is said after two in a row.
    const before = state.last[service.id];
    const confirmed =
      result.state === 'down' && before?.state !== 'down' && before?.pending !== true
        ? { ...result, state: before?.state ?? 'up', pending: true }
        : result;
    state.last[service.id] = { ...confirmed, at: now.toISOString() };
    state.days[service.id] ??= [];
    const days = state.days[service.id];
    let today = days.at(-1);
    if (today?.day !== day) {
      today = { day, checks: 0, down: 0 };
      days.push(today);
      if (days.length > DAYS) days.splice(0, days.length - DAYS);
    }
    today.checks += 1;
    if (confirmed.state === 'down') today.down += 1;
  });
  state.checked = now.toISOString();
  await env.STATUS.put(KEY, JSON.stringify(state));
}

/** The website's own font and mark, served from here so the page needs nothing else. */
async function asset(from, type) {
  const res = await fetch(from, { cf: { cacheTtl: 86_400, cacheEverything: true } });
  return new Response(res.body, {
    status: res.status,
    headers: { 'content-type': type, 'cache-control': 'public, max-age=604800' },
  });
}

function summary(state) {
  return {
    checked: state.checked,
    services: SERVICES.map((s) => {
      const last = state.last[s.id];
      return { id: s.id, name: s.name, state: last?.state ?? 'unknown', ms: last?.ms ?? null };
    }),
  };
}

const html = (text) =>
  String(text).replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c],
  );

function headline(state) {
  if (state.checked === null)
    return ['unknown', 'Not checked yet.', 'The first check runs within five minutes.'];
  const down = SERVICES.filter((s) => state.last[s.id]?.state === 'down');
  const slow = SERVICES.filter((s) => state.last[s.id]?.state === 'slow');
  if (down.length === 0 && slow.length === 0) return ['up', 'Everything is running.', ''];
  if (down.length === 0)
    return ['slow', sentence(`${list(slow)} ${verb(slow)} slow right now.`), ''];
  return [
    'down',
    sentence(`${list(down)} ${verb(down)} not answering.`),
    'Your projects on your own computer are not affected.',
  ];
}

const list = (services) => {
  const names = services.map((s) => s.phrase);
  return names.length < 3
    ? names.join(' and ')
    : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
};

const verb = (services) =>
  services.length === 1 && !services[0].phrase.endsWith('s') ? 'is' : 'are';
const sentence = (text) => text[0].toUpperCase() + text.slice(1);

/** The share of checks that answered over the days kept, to one decimal. */
function uptime(days) {
  const checks = days.reduce((n, d) => n + d.checks, 0);
  if (checks === 0) return null;
  const down = days.reduce((n, d) => n + d.down, 0);
  return (Math.floor(((checks - down) / checks) * 1000) / 10).toFixed(1);
}

function bars(days) {
  const byDay = new Map(days.map((d) => [d.day, d]));
  const cells = [];
  const today = new Date();
  for (let i = DAYS - 1; i >= 0; i--) {
    const date = new Date(today.getTime() - i * 86_400_000).toISOString().slice(0, 10);
    const d = byDay.get(date);
    const level =
      d === undefined ? 'none' : d.down === 0 ? 'up' : d.down / d.checks > 0.1 ? 'down' : 'some';
    const label =
      d === undefined
        ? `${date}: no checks`
        : d.down === 0
          ? `${date}: answered every check`
          : `${date}: ${Math.round(d.down * 5)} minutes not answering`;
    cells.push(`<i class="b b--${level}" title="${label}"></i>`);
  }
  return cells.join('');
}

function ago(iso) {
  if (iso === null) return 'never';
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  return minutes < 1 ? 'just now' : minutes === 1 ? 'a minute ago' : `${minutes} minutes ago`;
}

function page(state) {
  const [mood, title, note] = headline(state);
  const rows = SERVICES.map((s) => {
    const last = state.last[s.id];
    const st = last?.state ?? 'unknown';
    const word = { up: 'Running', slow: 'Slow', down: 'Not answering', unknown: 'Not checked' }[st];
    const detail = st === 'down' ? html(last.why) : last ? `${last.ms} ms` : '';
    const share = uptime(state.days[s.id] ?? []);
    return `<li class="svc">
  <div class="svc__head">
    <span class="dot dot--${st}" aria-hidden="true"></span>
    <h2>${html(s.name)}</h2>
    <span class="svc__state svc__state--${st}">${word}</span>
  </div>
  <p class="svc__what">${html(s.what)}</p>
  <div class="bars" role="img" aria-label="Last ${DAYS} days">${bars(state.days[s.id] ?? [])}</div>
  <div class="svc__foot"><span>${DAYS} days ago</span><span>${share === null ? '' : `${share} % answered`}${detail ? ` · ${detail}` : ''}</span><span>Today</span></div>
</li>`;
  }).join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="60">
<title>Bezier status</title>
<link rel="icon" href="/mark.png">
<meta name="description" content="Whether Bezier's website, browser app, shared server and updates are answering.">
<style>
@font-face { font-family: Archivo; src: url("/archivo.woff2") format("woff2"); font-weight: 100 900; font-stretch: 62% 125%; font-display: swap; }
:root {
  color-scheme: dark;
  --ground: #09090a; --panel: #131315; --line: #2a2a2c; --faint: #6a6c6e; --dim: #a0a0a6; --text: #e0e0e0; --bright: #f2f2f4;
  --up: #3ecf8e; --slow: #e5b84a; --down: #ff5a52; --none: #1d1d20;
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--ground); color: var(--text); font: 400 15px/1.55 Archivo, system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
main { max-width: 760px; margin: 0 auto; padding: clamp(40px, 9vw, 96px) 20px 64px; }
.mark { display: inline-flex; align-items: center; gap: 10px; color: var(--bright); font-size: 18px; font-weight: 600; font-stretch: 114%; text-decoration: none; }
.mark img { width: 28px; height: 28px; }
.mark__page { color: var(--faint); font-weight: 400; }
h1 { margin: 28px 0 6px; font-size: clamp(32px, 6vw, 52px); line-height: 1.05; font-weight: 640; font-stretch: 92%; letter-spacing: -.02em; text-wrap: balance;
  background: linear-gradient(180deg, #fff 0%, #c9c9cf 60%, #8d8d95 100%); -webkit-background-clip: text; background-clip: text; color: transparent; }
.mood { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; color: var(--dim); }
.lede { margin: 4px 0 0; color: var(--dim); }
ul { list-style: none; margin: 44px 0 0; padding: 0; display: grid; gap: 12px; }
.svc { background: var(--panel); border: 1px solid var(--line); border-radius: 14px; padding: 18px 20px 14px; }
.svc__head { display: flex; align-items: center; gap: 10px; }
.svc h2 { margin: 0; font-size: 16px; font-weight: 600; color: var(--bright); }
.svc__state { margin-left: auto; font-size: 13px; color: var(--dim); }
.svc__state--down { color: var(--down); } .svc__state--slow { color: var(--slow); }
.svc__what { margin: 2px 0 14px 20px; color: var(--faint); font-size: 13px; }
.dot { width: 10px; height: 10px; border-radius: 50%; background: var(--faint); flex: none; }
.dot--up { background: var(--up); box-shadow: 0 0 0 4px color-mix(in srgb, var(--up) 18%, transparent); }
.dot--slow { background: var(--slow); } .dot--down { background: var(--down); box-shadow: 0 0 0 4px color-mix(in srgb, var(--down) 22%, transparent); }
.bars { display: grid; grid-template-columns: repeat(${DAYS}, 1fr); gap: 2px; height: 28px; }
.b { display: block; border-radius: 2px; background: var(--none); }
.b--up { background: color-mix(in srgb, var(--up) 70%, #000); } .b--some { background: var(--slow); } .b--down { background: var(--down); }
.b:hover { filter: brightness(1.35); }
.svc__foot { display: flex; justify-content: space-between; gap: 12px; margin-top: 8px; font-size: 12px; color: var(--faint); font-variant-numeric: tabular-nums; }
footer { margin-top: 40px; color: var(--faint); font-size: 13px; display: grid; gap: 6px; }
footer a { color: var(--dim); }
@media (max-width: 520px) { .svc__foot span:first-child, .svc__foot span:last-child { display: none; } .bars { gap: 1px; } }
</style>
</head>
<body>
<main>
<a class="mark" href="https://bezier-cad.xyz/"><img src="/mark.png" alt="" width="28" height="28"><span>bezier</span><span class="mark__page">status</span></a>
<h1>${html(title)}</h1>
<p class="mood"><span class="dot dot--${mood}" aria-hidden="true"></span>Last checked ${ago(state.checked)}</p>
${note ? `<p class="lede">${html(note)}</p>` : ''}
<ul>
${rows}
</ul>
<footer>
<p>Checked every five minutes from Cloudflare’s network, not from the server that runs Bezier’s services, so this page still answers when that server does not. A service counts as not answering after two failed checks in a row.</p>
<p>Bezier itself works without any of these: your projects live on your computer. <a href="https://github.com/ProfessorEngineergit/Bezier">The code, this page included, is on GitHub.</a></p>
</footer>
</main>
</body>
</html>`;
}
