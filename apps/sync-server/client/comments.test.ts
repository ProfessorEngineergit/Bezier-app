/**
 * Comments as people leave them: Johann's project has its comment channel, Carol comments with a
 * link to look and comment, Lena answers as a reader, and everyone sees the thread. What does not
 * fit (too long, an answer to nothing, a link to look only) never gets in.
 */

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { type Stack, startStack } from '../test/harness.ts';
import {
  type CommentOp,
  type CommentsDoc,
  commentsCodec,
  commentsModel,
  emptyComments,
  threads,
} from './comments.ts';
import { commentChannelId, LiveChannel } from './live.ts';
import { LiveSync } from './live-sync.ts';
import { VaultClient } from './vault-client.ts';
import { createViewLink, openViewLink, registerCommentChannel } from './view-links.ts';

let stack: Stack;
before(async () => {
  stack = await startStack();
});
after(async () => {
  await stack.stop();
});

const id = (n: number) => n.toString(16).padStart(24, '0');
const comment = (n: number, text: string, extra: object = {}) => ({
  op: 'add' as const,
  comment: { id: id(n), at: new Date().toISOString(), author: 'Carol', text, ...extra },
});

async function until(what: () => boolean, label: string) {
  for (let i = 0; i < 200; i++) {
    if (what()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`waited for: ${label}`);
}

test('the model takes comments and answers, and leaves out what does not fit', () => {
  let doc: CommentsDoc = emptyComments;
  const apply = (op: CommentOp) => commentsModel.apply(doc, op);
  doc = apply(comment(1, 'The wall is thin here.', { anchor: { point: [1, 2, 3] } })) ?? doc;
  assert.equal(doc.comments.length, 1);
  assert.equal(apply(comment(1, 'Again')), null, 'the same id twice');
  assert.equal(apply(comment(2, 'x'.repeat(3000))), null, 'too long');
  assert.equal(apply(comment(3, '   ')), null, 'empty');
  assert.equal(apply(comment(4, 'To nothing', { replyTo: id(99) })), null, 'an answer to nothing');
  doc = apply(comment(5, 'Made it 3 mm.', { replyTo: id(1) })) ?? doc;
  doc = apply({ op: 'resolve', id: id(1), resolved: true }) ?? doc;
  const [thread] = threads(doc);
  assert.equal(thread?.root.resolved, true);
  assert.equal(thread?.replies[0]?.text, 'Made it 3 mm.');
  // Where its face was, so it can go with the face; a broken vector is left out, the rest stays.
  const anchor = { ref: 'F:extrude-1:end', point: [1, 2, 3], origin: [0, 0, 3], normal: [0, 0, 1] };
  doc = apply(comment(6, 'On the lid.', { anchor })) ?? doc;
  assert.deepEqual(doc.comments.at(-1)?.anchor, anchor);
  doc = apply(comment(7, 'Odd one.', { anchor: { point: [1, 2, 3], origin: [0, 'x', 0] } })) ?? doc;
  assert.deepEqual(doc.comments.at(-1)?.anchor, { point: [1, 2, 3] });
  // Read back from a checkpoint, field by field.
  assert.deepEqual(commentsCodec.decode(commentsCodec.encode(doc)), doc);
});

test('a link that allows comments comments, and the owner sees it live', async () => {
  const conn = await stack.as('alice');
  const johann = new VaultClient(conn);
  const vault = await johann.create('Motorhalter', 'Johann');
  const channel = await commentChannelId(vault, 'p-1');
  await registerCommentChannel(conn, vault, channel);
  const own = LiveChannel.byId<CommentsDoc, CommentOp>(conn, vault, channel, commentsCodec);
  await own.create(emptyComments);

  const seen: CommentsDoc[] = [];
  const mine = new LiveSync({
    channel: own,
    model: commentsModel,
    from: { seq: 0, confirmed: emptyComments, pending: [] },
    canWrite: true,
    onChange: (doc) => void seen.push(doc),
  });
  mine.start();

  const made = await createViewLink(conn, vault, { label: 'review', comments: true });
  const opened = await openViewLink(
    made.link.replace(/s=[^&]+/, `s=${encodeURIComponent(stack.url)}`),
  );
  assert.equal(opened.comments, true);
  const theirs = new LiveSync({
    channel: LiveChannel.byId<CommentsDoc, CommentOp>(
      opened.conn,
      opened.vault,
      channel,
      commentsCodec,
    ),
    model: commentsModel,
    from: { seq: 0, confirmed: emptyComments, pending: [] },
    canWrite: true,
    checkpoints: false,
    onChange: () => {},
  });
  theirs.start();
  theirs.edit([
    comment(1, 'Could the slot be 1 mm wider?', { anchor: { ref: 'F:extrude-1:end' } }),
  ]);
  await until(() => mine.target.comments.length === 1, 'the comment arrives');
  assert.equal(mine.target.comments[0]?.text, 'Could the slot be 1 mm wider?');

  // A link to look only sends nothing that lands.
  const lookOnly = await createViewLink(conn, vault, { label: 'look' });
  const looking = await openViewLink(
    lookOnly.link.replace(/s=[^&]+/, `s=${encodeURIComponent(stack.url)}`),
  );
  await assert.rejects(
    LiveChannel.byId<CommentsDoc, CommentOp>(
      looking.conn,
      looking.vault,
      channel,
      commentsCodec,
    ).send({
      id: id(7),
      ops: [comment(7, 'Sneaking in')],
    }),
  );
  await mine.stop();
  await theirs.stop();
  // The account's live socket would otherwise keep reconnecting after the server stops.
  conn.liveSocket()?.close();
});
