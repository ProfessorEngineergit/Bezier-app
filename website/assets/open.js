/*
 * The page a shared link leads to (/open/#join=… or #view=…). Everything after # stays in this
 * browser: the page reads it, asks the project's server whether the link still works, reads the
 * link's note (who shares what) with the link's own secret, and offers the ways on. The secret is
 * never put in a request; the server gets the token derived from it, whose hash it already holds.
 * Mirrors apps/sync-server/client/share-links.ts and protocol/identity.ts.
 */

const SECRET = /^([0-9a-f]{32})\.([\w-]{43})$/;
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/i;
const SHARED = 'https://sync.bezier-cad.xyz';
const APP = 'https://app.bezier-cad.xyz/';

const $ = (id) => document.getElementById(id);

function fromB64(text) {
  const std = text.replaceAll('-', '+').replaceAll('_', '/');
  const bin = atob(std + '='.repeat((4 - (std.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function toB64(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

async function hkdf(secret, info) {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(32),
      info: new TextEncoder().encode(info),
    },
    key,
    256,
  );
  return new Uint8Array(bits);
}

async function openNote(secret, sealedText) {
  const sealed = fromB64(sealedText);
  if (sealed[0] !== 2) return null;
  const key = await crypto.subtle.importKey(
    'raw',
    await hkdf(secret, 'bezier-sync/invite-key'),
    'AES-GCM',
    false,
    ['decrypt'],
  );
  const header = sealed.subarray(0, 15);
  const purpose = new TextEncoder().encode('note');
  const aad = new Uint8Array(header.length + purpose.length);
  aad.set(header);
  aad.set(purpose, header.length);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: sealed.subarray(3, 15), additionalData: aad },
    key,
    sealed.subarray(15),
  );
  return JSON.parse(new TextDecoder().decode(plain));
}

/** The server named by `s=`: a host means https; a full origin is kept as written. */
function serverFrom(param) {
  if (param === null || param === '') return null;
  if (HOST.test(param)) return `https://${param.toLowerCase()}`;
  try {
    const url = new URL(param);
    const plain =
      (url.protocol === 'https:' || url.protocol === 'http:') &&
      !url.username &&
      !url.password &&
      (url.pathname === '/' || url.pathname === '') &&
      !url.search &&
      !url.hash;
    return plain ? url.origin : null;
  } catch {
    return null;
  }
}

function parse(hash) {
  const params = new URLSearchParams(hash.slice(1));
  const kind = params.has('join') ? 'join' : params.has('view') ? 'view' : null;
  if (kind === null || (params.has('join') && params.has('view'))) return null;
  const match = SECRET.exec(params.get(kind) ?? '');
  const server = serverFrom(params.get('s'));
  if (match === null || server === null) return null;
  return { kind, vault: match[1], secret: fromB64(match[2]), server };
}

/** Whether the link still works, and its note; null when it ended or never was. */
async function preview(link) {
  const token = toB64(await hkdf(link.secret, 'bezier-sync/invite-token'));
  const res =
    link.kind === 'join'
      ? await fetch(`${link.server}/v1/vaults/${link.vault}/invites/open`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token }),
          referrerPolicy: 'no-referrer',
        })
      : await fetch(`${link.server}/v1/vaults/${link.vault}/views/open`, {
          method: 'POST',
          headers: { 'x-bezier-view': `${link.vault}.${token}` },
          referrerPolicy: 'no-referrer',
        });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(String(res.status));
  const body = await res.json();
  let note = {};
  if (typeof body.note === 'string')
    note = (await openNote(link.secret, body.note).catch(() => null)) ?? {};
  return {
    from: typeof note.from === 'string' ? note.from.slice(0, 80) : null,
    project: typeof note.project === 'string' ? note.project.slice(0, 120) : null,
    comments: body.comments === true,
    role: typeof body.role === 'string' ? body.role : null,
  };
}

/** Hides through the style as well: the site's buttons set their own display. */
function setHidden(el, hidden) {
  el.hidden = hidden;
  el.style.display = hidden ? 'none' : '';
}

function show(state) {
  for (const el of document.querySelectorAll('[data-state]'))
    setHidden(el, el.dataset.state !== state);
}

async function main() {
  for (const el of document.querySelectorAll('[hidden]')) setHidden(el, true);
  const hash = window.location.hash;
  const link = parse(hash);
  if (link === null) return show(hash === '' ? 'empty' : 'broken');

  // The ways on carry the same fragment; nothing else of it ever leaves this page.
  $('open-app').href = `bezier://open${hash}`;
  $('open-browser').href = `${APP}${hash}`;
  setHidden($('open-browser'), false);
  if (link.server !== SHARED) {
    $('server').textContent =
      `It is on a server someone runs themselves: ${link.server.replace(/^https:\/\//, '')}.`;
    setHidden($('server'), false);
  }
  show('checking');
  let seen;
  try {
    seen = await preview(link);
  } catch {
    // The server cannot be reached from here; the app can still try.
    seen = { from: null, project: null, comments: link.kind === 'view' };
  }
  if (seen === null) {
    $('ended-who').textContent = 'whoever sent it';
    return show('ended');
  }
  const who = seen.from ?? 'Someone';
  const what = seen.project ?? 'a project';
  $('title').textContent =
    link.kind === 'join' ? `${who} invites you to ${what}.` : `${who} shares ${what} with you.`;
  document.title = `${$('title').textContent} · Bezier`;
  $('lede').textContent =
    link.kind === 'join' && seen.role === 'reader'
      ? 'Open it to look at it and comment, under your name. You will be asked for the name, and nothing else.'
      : link.kind === 'join'
        ? 'Open it in Bezier to work on it together. You will be asked for a name, and nothing else.'
        : seen.comments
          ? 'Look at it in the browser: turn it, measure it, leave comments. No account needed. To change it, ask for an invite to edit.'
          : 'Look at it in the browser: turn it and measure it. No account needed.';
  // An invite to edit needs the app's editing, which the browser app has too; looking is
  // quickest in the browser, so that comes first there.
  if (link.kind === 'view') {
    $('ways').prepend($('open-browser'));
    $('open-browser').classList.add('button--accent');
    $('open-app').classList.remove('button--accent');
  }
  show('ready');
}

main();
// A second link pasted into the same tab changes only the fragment: read it again.
window.addEventListener('hashchange', () => window.location.reload());
