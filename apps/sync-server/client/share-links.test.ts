/**
 * Links as people send them: the page they lead to can tell who shares what and whether the link
 * still works, without an account; a link that ended or was stopped says nothing; a link to look
 * may comment only where it is allowed; a reader may comment and not edit; the server says what
 * it allows. And the link text itself: read in every form Bezier wrote, nothing else.
 */

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { toB64 } from '../protocol/bytes.ts';
import { inviteMaterial } from '../protocol/identity.ts';
import { type Stack, startStack } from '../test/harness.ts';
import { parseShareLink, previewLink, serverFrom, shareLink } from './share-links.ts';
import { VaultClient } from './vault-client.ts';
import { createViewLink, registerCommentChannel, withdrawViewLink } from './view-links.ts';

let stack: Stack;
before(async () => {
  stack = await startStack();
});
after(async () => {
  await stack.stop();
});

const comments = 'c0'.repeat(16);
const edits = 'e0'.repeat(16);
const editId = (n: number) => n.toString(16).padStart(24, '0');

test('a link is read in the form it is made and in the old forms, and nothing else', () => {
  const secret = new Uint8Array(32).fill(7);
  const vault = 'a'.repeat(32);
  const link = shareLink('join', 'https://sync.bezier-cad.xyz', vault, secret, { project: 'p-1' });
  assert.match(
    link,
    /^https:\/\/bezier-cad\.xyz\/open\/#join=a{32}\.[\w-]{43}&s=sync\.bezier-cad\.xyz&p=p-1$/,
  );
  const parsed = parseShareLink(link);
  assert.equal(parsed?.server, 'https://sync.bezier-cad.xyz');
  assert.equal(parsed?.kind, 'join');
  assert.equal(parsed?.project, 'p-1');
  // A server on a home network keeps its scheme and port.
  const home = parseShareLink(shareLink('view', 'http://10.0.0.5:8787', vault, secret));
  assert.equal(home?.server, 'http://10.0.0.5:8787');
  // The old forms: the server's own address.
  const old = `https://sync.example.org/#join=${vault}.${toB64(secret)}`;
  assert.equal(parseShareLink(old)?.server, 'https://sync.example.org');
  assert.equal(
    parseShareLink(`bezier://open#view=${vault}.${toB64(secret)}&s=example.org`)?.kind,
    'view',
  );
  // Crafted links are refused.
  for (const bad of [
    `https://bezier-cad.xyz/open/#join=${vault}.short&s=example.org`,
    `https://bezier-cad.xyz/open/#join=${vault}.${toB64(secret)}&s=javascript:alert(1)`,
    `https://bezier-cad.xyz/open/#join=${vault}.${toB64(secret)}&s=https://user:pw@example.org`,
    `https://bezier-cad.xyz/open/#join=${vault}.${toB64(secret)}&s=https://example.org/path`,
    `https://bezier-cad.xyz/open/#join=${vault}.${toB64(secret)}&view=${vault}.${toB64(secret)}&s=x.org`,
    `https://bezier-cad.xyz/open/#join=${vault}.${toB64(secret)}&s=x.org&p=../../etc`,
    `bezier://open#join=${vault}.${toB64(secret)}`,
    'file:///etc/passwd#join=x',
  ]) {
    assert.equal(parseShareLink(bad), null, bad);
  }
  assert.equal(serverFrom('Sync.Example.org'), 'https://sync.example.org');
});

test('an invite says who invites to what before any account, and nothing once it is gone', async () => {
  const johann = new VaultClient(await stack.as('alice'));
  const vault = await johann.create('Motorhalter', 'Johann');
  const { link, id } = await johann.invite(vault, 'writer', {
    days: 1,
    uses: 2,
    note: { from: 'Johann', project: 'Motorhalter' },
  });
  const parsed = parseShareLink(link);
  if (parsed === null) throw new Error('unreadable link');
  const server = parseShareLink(link.replace(/s=[^&]+/, `s=${encodeURIComponent(stack.url)}`));
  if (server === null) throw new Error('no server');
  const preview = await previewLink(server);
  assert.deepEqual(
    { from: preview?.from, project: preview?.project, role: preview?.role },
    { from: 'Johann', project: 'Motorhalter', role: 'writer' },
  );
  await johann.withdrawInvite(vault, id);
  assert.equal(await previewLink(server), null);

  // One that runs out by itself.
  const short = await johann.invite(vault, 'reader', { days: 1 });
  const shortLink = parseShareLink(
    short.link.replace(/s=[^&]+/, `s=${encodeURIComponent(stack.url)}`),
  );
  if (shortLink === null) throw new Error('no link');
  assert.notEqual(await previewLink(shortLink), null);
  await stack.advance(2 * 86_400_000);
  assert.equal(await previewLink(shortLink), null);
  await stack.advance(0);
});

test('a link to look may comment where the project keeps comments, and nowhere else', async () => {
  const conn = await stack.as('alice');
  const johann = new VaultClient(conn);
  const vault = await johann.create('Halter', 'Johann');
  await registerCommentChannel(conn, vault, comments);
  const lookOnly = await createViewLink(conn, vault, { label: 'look', days: 7 });
  const mayComment = await createViewLink(conn, vault, {
    label: 'comment',
    days: 7,
    comments: true,
  });

  const post = async (link: string, channel: string, n: number) => {
    const parsed = parseShareLink(link);
    if (parsed === null) throw new Error('no link');
    const { token } = await inviteMaterial(parsed.secret);
    return fetch(`${stack.url}/v1/vaults/${vault.id}/live/${channel}`, {
      method: 'POST',
      headers: { 'x-bezier-view': `${vault.id}.${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id: editId(n), sealed: 'Y29tbWVudA' }),
    });
  };
  assert.equal((await post(mayComment.link, comments, 1)).status, 200);
  assert.equal((await post(mayComment.link, edits, 2)).status, 403);
  assert.equal((await post(lookOnly.link, comments, 3)).status, 403);
  // The author recorded is the link's short id, never its token.
  const read = await fetch(`${stack.url}/v1/vaults/${vault.id}/live/${comments}?after=0`, {
    headers: { authorization: `Bearer ${conn.sessionToken}` },
  });
  const body = (await read.json()) as { edits: { by?: string; author?: string }[] };
  const author = JSON.stringify(body.edits[0]);
  assert.match(author, /link-[0-9a-f]{16}/);
  const parsed = parseShareLink(mayComment.link);
  if (parsed === null) throw new Error('no link');
  assert.ok(!author.includes((await inviteMaterial(parsed.secret)).token));

  // Stopped, the link does nothing at all.
  await withdrawViewLink(conn, vault, mayComment.id);
  assert.equal((await post(mayComment.link, comments, 4)).status, 404);
});

test('a reader comments, and cannot edit; comments have a limit of their own', async () => {
  const conn = await stack.as('alice');
  const johann = new VaultClient(conn);
  const vault = await johann.create('Lager', 'Johann');
  await registerCommentChannel(conn, vault, comments);
  const lenaConn = await stack.as('bob');
  await new VaultClient(lenaConn).join((await johann.invite(vault, 'reader')).link, 'Lena');
  const post = (channel: string, n: number) =>
    fetch(`${stack.url}/v1/vaults/${vault.id}/live/${channel}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${lenaConn.sessionToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ id: editId(100 + n), sealed: 'eA' }),
    });
  assert.equal((await post(comments, 0)).status, 200);
  assert.equal((await post(edits, 1)).status, 403);
  let limited = 0;
  for (let n = 2; n < 40; n++) if ((await post(comments, n)).status === 429) limited += 1;
  assert.ok(limited > 0, 'comments were never limited');
});

test('the server says what it allows', async () => {
  const res = await fetch(`${stack.url}/v1/server`);
  assert.equal(res.status, 200);
  const info = (await res.json()) as { limits: Record<string, number | null> };
  assert.equal(info.limits.editsPerSecond, 50);
  assert.equal(info.limits.viewLinkDays, 90);
  assert.equal(typeof info.limits.commentsPerMinute, 'number');
});
