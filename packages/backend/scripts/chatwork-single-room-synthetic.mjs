import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';

const [phase] = process.argv.slice(2);
const phases = new Set(['primary', 'restore']);
const expectedDb = 'erp4_synthetic_room_' + phase;
const url = new URL(process.env.DATABASE_URL ?? 'invalid:');
const fail = (label) => { throw new Error(label); };
if (
  !phases.has(phase) ||
  process.env.GITHUB_ACTIONS !== 'true' ||
  process.env.RUNNER_ENVIRONMENT !== 'github-hosted' ||
  process.env.GITHUB_REF !== 'refs/heads/dot/synthetic-one-room-20261218' ||
  process.env.CHATWORK_SYNTHETIC_ROOM_CONFIRM !== '1' ||
  process.env.NODE_ENV !== 'test' ||
  process.env.AUTH_MODE !== 'header' ||
  process.env.MAIL_TRANSPORT !== 'stub' ||
  process.env.CHAT_ATTACHMENT_PROVIDER !== 'local' ||
  url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1' ||
  url.username !== 'erp4_synthetic_room' ||
  url.pathname !== '/' + expectedDb || !/^[1-9][0-9]*$/.test(url.port) ||
  url.search !== '?schema=public' ||
  Object.keys(process.env).some((key) => /^(?:VAPID_|WEB_PUSH_|SMTP_HOST$|SENDGRID_API_KEY$|ERP4_GDRIVE_|CHAT_ATTACHMENT_GDRIVE_|SHADOW_DATABASE_URL$)/.test(key))
) fail('Isolation preflight rejected');
const temporaryRoot = await realpath(process.env.RUNNER_TEMP);
const root = await realpath(process.env.CHATWORK_SYNTHETIC_ROOM_ROOT);
const storage = await realpath(process.env.CHAT_ATTACHMENT_LOCAL_DIR);
assert.equal(path.dirname(root), temporaryRoot, 'workspace parent');
assert.match(path.basename(root), /^erp4-synthetic-room\.[a-zA-Z0-9]+$/);
assert.equal(storage, path.join(root, phase + '-store'), 'dedicated storage');
const evidenceFile = path.join(root, 'observed.synthetic.json');
const [{ prisma }, { buildServer }] = await Promise.all([
  import('../dist/services/db.js'),
  import('../dist/server.js'),
]);

const roomId = 'synthetic-one-room';
const actors = { author: 'synthetic-author', viewer: 'synthetic-viewer', left: 'synthetic-departed', other: 'synthetic-outsider' };
const mk = (id, who, time, body, parent = null) => ({
  id: 'synthetic-' + id, roomId, userId: actors[who], body,
  createdAt: new Date(time), parentMessageId: parent, threadRootId: parent,
});
const rows = [
  mk('a', 'author', '2026-01-03T00:00:00Z', 'synthetic-search-marker'),
  mk('b', 'viewer', '2026-01-01T00:00:00Z', 'same text', 'synthetic-a'),
  mk('b2', 'viewer', '2026-01-01T00:00:00Z', 'same text', 'synthetic-a'),
  mk('q', 'viewer', '2026-01-02T00:00:00Z', 'Synthetic quote of B, text only'),
  mk('c', 'viewer', '2026-01-04T00:00:00Z', 'Nested', 'synthetic-b'),
  mk('p', 'author', '2026-01-04T00:00:00Z', 'Orphan', 'synthetic-absent'),
  mk('u', 'unmapped', '2026-01-04T00:00:00Z', 'Unmapped'),
];
const payload = Buffer.from('synthetic bytes only\n');
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const fields = { id: true, roomId: true, userId: true, body: true, createdAt: true, parentMessageId: true, threadRootId: true, activitySequence: true };
const readRows = () => prisma.chatMessage.findMany({ where: { roomId }, orderBy: { activitySequence: 'asc' }, select: fields });
const serial = (items) => JSON.parse(JSON.stringify(items, (_, value) => typeof value === 'bigint' ? String(value) : value));
let app;
function req(method, url, actor, payload) {
  return app.inject({ method, url, headers: { 'x-user-id': actor, 'x-roles': 'user' }, payload });
}
const json = (res, label, expected=200) => {
  assert.equal(res.statusCode, expected, label);
  return res.json();
};
const unread = async () => (await json(await req('GET', '/chat-rooms/' + roomId + '/unread', actors.viewer), 'unread route')).unreadCount;
const notices = () => prisma.appNotification.count();

function plan(input, stored) {
  // Only the bounded synthetic fixture planner. Never a production importer.
  const order = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  const keys = ['id', 'roomId', 'userId', 'body', 'createdAt', 'parentMessageId', 'threadRootId'];
  const same = (a, b) => keys.every((key) => key === 'createdAt'
    ? a[key] instanceof Date && b[key] instanceof Date && a[key].getTime() === b[key].getTime()
    : a[key] === b[key]);
  const existing = new Map(stored.map((row) => [row.id, row]));
  const incoming = new Map(), held = Object.create(null), duplicates = [], added = [];
  for (const row of input) {
    const group = incoming.get(row.id) ?? [];
    group.push(row);
    incoming.set(row.id, group);
  }
  const ids = [...incoming.keys()].sort(order), selected = new Map();
  for (const id of ids) {
    const group = incoming.get(id), row = group[0], prior = existing.get(id);
    if (group.some((v) => !same(v, row)) || (prior && !same(prior, row))) {
      held[id] = 'identity-conflict';
      continue;
    }
    if (!row.userId) { held[id] = 'actor'; continue; }
    if (prior) { duplicates.push(...group.map((v) => v.id)); continue; }
    selected.set(id, row);
  }
  const active = [], done = new Set();
  function resolve(id) {
    if (Object.hasOwn(held, id)) return false;
    if (existing.has(id) || done.has(id)) return true;
    const row = selected.get(id);
    if (!row) return false;
    const i = active.indexOf(id);
    if (i >= 0) {
      for (const cyclic of active.slice(i)) held[cyclic] = 'cycle';
      return false;
    }
    active.push(id);
    if (row.parentMessageId) {
      const parent = existing.get(row.parentMessageId) ?? selected.get(row.parentMessageId);
      if (held[row.parentMessageId] === 'identity-conflict') held[id] = 'parent-conflict';
      else if (!parent) held[id] = Object.hasOwn(held, row.parentMessageId) ? 'parent-held' : 'parent';
      else if (!resolve(row.parentMessageId)) {
        if (!Object.hasOwn(held, id)) held[id] = 'parent-held';
      } else if (parent.roomId !== row.roomId) held[id] = 'parent-room';
      else if (parent.parentMessageId || row.threadRootId !== parent.id) held[id] = 'depth';
    } else if (row.threadRootId !== null) held[id] = 'thread-root';
    active.pop();
    if (Object.hasOwn(held, id)) return false;
    done.add(id);
    added.push(row);
    for (let i = 1; i < incoming.get(id).length; i++) duplicates.push(id);
    return true;
  }
  for (const id of ids) if (selected.has(id)) resolve(id);
  return { added, duplicates: duplicates.sort(order),
    held: Object.fromEntries(Object.entries(held).sort(([a], [b]) => order(a, b))) };
}
const expectedHeld = { 'synthetic-c': 'depth', 'synthetic-p': 'parent', 'synthetic-u': 'actor' };
async function assertReplay() {
  const before = await readRows(), count = await notices(), unreadBefore = await unread();
  const next = plan(rows, before);
  assert.deepEqual(next.held, expectedHeld);
  assert.equal(next.added.length, 0);
  assert.equal(next.duplicates.length, 4);
  assert.deepEqual(await readRows(), before);
  assert.equal(await notices(), count);
  assert.equal(await unread(), unreadBefore);
}
async function assertThreadPagination() {
  const before = await readRows();
  const statesBefore = serial(await prisma.chatReadState.findMany({
    where: { roomId }, orderBy: { userId: 'asc' },
  }));
  const noticeBefore = await notices();
  const unreadBefore = await unread();
  const threadUrl = '/chat-messages/synthetic-a/thread?limit=1';
  const first = json(await req('GET', threadUrl, actors.viewer), 'thread first page');
  assert.deepEqual(first.replies.map((v) => v.id), ['synthetic-b']);
  assert.equal(first.replyCount, 2);
  assert.ok(typeof first.nextCursor === 'string' && first.nextCursor.length > 0);
  const cursor = encodeURIComponent(first.nextCursor);
  // A reply ID resolves to the same root and the cursor is bound to the actor/root.
  const second = json(await req('GET', '/chat-messages/synthetic-b/thread?limit=1&cursor=' + cursor, actors.viewer), 'thread second page');
  assert.deepEqual(second.replies.map((v) => v.id), ['synthetic-b2']);
  assert.equal(second.replyCount, 2);
  assert.equal(second.nextCursor, null);
  for (const actor of [actors.other, actors.left]) {
    assert.equal((await req('GET', threadUrl, actor)).statusCode, 404, 'thread ACL');
    assert.equal((await req('GET', threadUrl + '&cursor=' + cursor, actor)).statusCode, 404, 'thread cursor ACL');
  }
  // Read audit logs are permitted; migration state and application notices must not change.
  assert.deepEqual(await readRows(), before);
  assert.deepEqual(serial(await prisma.chatReadState.findMany({
    where: { roomId }, orderBy: { userId: 'asc' },
  })), statesBefore);
  assert.equal(await notices(), noticeBefore);
  assert.equal(await unread(), unreadBefore);
}
async function visibility() {
  const markerUrl = '/chat-messages/search?q=synthetic-search-marker&limit=20';
  const timelineUrl = '/chat-rooms/' + roomId + '/messages?limit=20';
  const attachmentUrl = '/chat-attachments/synthetic-present-attachment';
  const timeline = json(await req('GET', timelineUrl, actors.viewer), 'viewer timeline');
  assert.ok(timeline.items.some((v) => v.id === 'synthetic-a'));
  const thread = json(await req('GET', '/chat-messages/synthetic-a/thread?limit=20', actors.viewer), 'thread');
  assert.deepEqual(thread.replies.map((v) => v.id).sort(), ['synthetic-b', 'synthetic-b2']);
  await assertThreadPagination();
  const search = json(await req('GET', markerUrl, actors.viewer), 'viewer search');
  assert.deepEqual(search.items.map((v) => v.id), ['synthetic-a']);
  const dl = await req('GET', attachmentUrl, actors.viewer);
  assert.equal(dl.statusCode, 200, 'viewer download');
  assert.equal(sha(dl.rawPayload), sha(payload));
  const missing = await req('GET', '/chat-attachments/synthetic-missing-original', actors.viewer);
  assert.equal(missing.statusCode, 404);
  for (const actor of [actors.other, actors.left]) {
    assert.ok([403, 404].includes((await req('GET', timelineUrl, actor)).statusCode), 'timeline denied');
    assert.equal(json(await req('GET', markerUrl, actor), 'denied actor global search').items.length, 0);
    assert.ok([403, 404].includes((await req('GET', attachmentUrl, actor)).statusCode), 'attachment denied');
  }
}
async function assertPostRestoreContinuation() {
  const before = await readRows();
  assert.equal(before.length, 6);
  const boundary = before.at(-1);
  json(await req('POST', '/chat-rooms/' + roomId + '/read', actors.viewer, {
    through: boundary.createdAt.toISOString(), throughMessageId: boundary.id,
  }), 'restore explicit read boundary');
  const state = await prisma.chatReadState.findUnique({ where: {
    roomId_userId: { roomId, userId: actors.viewer },
  } });
  assert.equal(state.lastReadActivitySequence, boundary.activitySequence);
  assert.equal(state.lastReadMessageId, boundary.id);
  assert.equal(await unread(), 0);
  const noticesBefore = await notices();
  const live = json(await req('POST', '/chat-rooms/' + roomId + '/messages', actors.author, {
    body: 'Synthetic post-restore root',
  }), 'post restore root');
  const after = await readRows();
  assert.equal(after.length, before.length + 1);
  assert.deepEqual(after.slice(0, -1), before, 'previous rows unchanged');
  const newRow = after.at(-1);
  assert.equal(newRow.id, live.id);
  assert.equal(newRow.roomId, roomId);
  assert.equal(newRow.userId, actors.author);
  assert.equal(newRow.body, "Synthetic post-restore root");
  assert.ok(newRow.activitySequence > boundary.activitySequence, 'restored sequence advanced');
  assert.equal(newRow.parentMessageId, null);
  assert.equal(newRow.threadRootId, null);
  assert.equal(await unread(), 1);
  assert.deepEqual(await prisma.appNotification.findMany({
    where: { messageId: live.id }, select: { userId: true, kind: true },
  }), [{ userId: actors.viewer, kind: 'chat_message' }]);
  assert.equal(await notices(), noticesBefore + 1);
}
async function checkRestore() {
  const previous = JSON.parse(await readFile(evidenceFile, 'utf8'));
  assert.deepEqual(serial(await readRows()), previous.messages, 'restored rows and relationships');
  assert.deepEqual(serial(await prisma.chatReadState.findMany({ where: {roomId}, orderBy: { userId: 'asc' } })), previous.states, 'restored read boundaries');
  assert.equal(await unread(), previous.viewerUnread, 'restored unread');
  assert.equal(await notices(), previous.notifications, 'restored application notification count');
  await visibility();
  await assertReplay();
  await assertPostRestoreContinuation();
  console.log('RESTORE_PASS: separate-container restore, attachment bytes, row identity, ACLs, pagination, resumed sequence and unread');
}
async function checkPrimary() {
  assert.equal(await prisma.chatRoom.count(), 0, 'fresh synthetic database');
  assert.equal(await notices(), 0);
  await prisma.userAccount.createMany({ data: Object.values(actors).map((id) => ({ id, userName: id, active: true })) });
  await prisma.chatRoom.create({ data: { id: roomId, type: 'private_group', name: 'Synthetic room', isOfficial: false } });
  await prisma.chatRoomMember.createMany({ data: [
    { roomId, userId: actors.author }, { roomId, userId: actors.viewer },
    { roomId, userId: actors.left, deletedAt: new Date('2026-01-05T00:00:00Z') },
  ]});
  assert.equal(await prisma.chatReadState.count(), 0, 'no prior read-state');
  const dry = plan(rows, await readRows());
  assert.deepEqual(plan([...rows].reverse(), []), dry, 'reverse-order synthetic fixture');
  assert.equal(dry.added.length, 4);
  assert.deepEqual(dry.held, expectedHeld);
  assert.equal((await readRows()).length, 0);
  assert.equal(await notices(), 0);
  // Fixture seed only. The prototype planner is not a production Chatwork importer.
  await prisma.$transaction(async (tx) => {
    for (const row of dry.added) await tx.chatMessage.create({ data: row });
    await tx.chatAttachment.create({ data: {
      id: 'synthetic-present-attachment', messageId: 'synthetic-a', provider: 'local',
      providerKey: 'synthetic-present-file', originalName: 'synthetic.txt',
      mimeType: 'text/plain', sha256: sha(payload), sizeBytes: payload.length,
    }});
  });
  await writeFile(path.join(storage, 'synthetic-present-file'), payload, { flag: 'wx' });
  const stored = await readRows();
  assert.deepEqual(stored.map((v) => v.id), ['synthetic-a', 'synthetic-b', 'synthetic-b2', 'synthetic-q']);
  for (const [index, row] of dry.added.entries()) {
    const { activitySequence, ...identity } = stored[index];
    assert.equal(typeof activitySequence, 'bigint');
    assert.deepEqual(identity, row);
  }
  const boundary = stored.at(-1);
  assert.notEqual(boundary.id, stored.reduce((a, b) => a.createdAt > b.createdAt ? a : b).id);
  for (const who of [actors.author, actors.viewer]) {
    json(await req('POST', '/chat-rooms/' + roomId + '/read', who, { through: boundary.createdAt.toISOString(), throughMessageId: boundary.id }), 'set explicit boundary');
    const state = await prisma.chatReadState.findUnique({ where: { roomId_userId: { roomId, userId: who } } });
    assert.equal(state.lastReadActivitySequence, boundary.activitySequence);
    assert.equal(state.lastReadMessageId, boundary.id);
    const result = json(await req('GET', '/chat-rooms/' + roomId + '/unread', who), 'historical unread');
    assert.equal(result.unreadCount, 0);
  }
  assert.equal(await notices(), 0, 'no historical notifications');
  const live = json(await req('POST', '/chat-rooms/' + roomId + '/messages', actors.author, { body: 'Synthetic live root' }), 'post live root');
  assert.equal(await unread(), 1, 'only one new unread');
  assert.deepEqual(await prisma.appNotification.findMany({ where: { messageId: live.id }, select: { userId: true, kind: true } }), [{ userId: actors.viewer, kind: 'chat_message' }]);
  await assertReplay();
  const reply = json(await req('POST', '/chat-messages/' + live.id + '/replies', actors.viewer, { body: 'Synthetic live reply' }), 'post reply', 201);
  assert.equal(reply.parentMessageId, live.id);
  assert.equal(reply.threadRootId, live.id);
  const storedAfter = await readRows();
  assert.equal(storedAfter.length, 6);
  assert.equal(new Set(storedAfter.map((v) => v.userId)).size, 2);
  await visibility();
  const states = await prisma.chatReadState.findMany({ where: {roomId}, orderBy: { userId: 'asc' } });
  await writeFile(evidenceFile, JSON.stringify({
    messages: serial(storedAfter), states: serial(states),
    viewerUnread: await unread(), notifications: await notices(),
  }), { flag: 'wx' });
  console.log('PRIMARY_PASS: synthetic seed, historical boundary, new post, replay, reply, ACL and attachment');
}
try {
  const db = await prisma.$queryRaw`SELECT current_database() AS db, current_user AS role, inet_server_port() AS port, current_setting('server_version_num')::int AS version`;
  assert.equal(db[0]?.db, expectedDb);
  assert.equal(db[0]?.role, 'erp4_synthetic_room');
  assert.equal(db[0]?.port, 5432);
  assert.ok(db[0]?.version >= 150000 && db[0]?.version < 160000);
  assert.equal(await prisma.pushSubscription.count(), 0, 'no external push subscriptions');
  app = await buildServer({ logger: false });
  json(await app.inject('/readyz'), 'database readiness');
  if (phase === 'primary') await checkPrimary();
  else await checkRestore();
  // The original pilot must pass before exercising the separate native-import fixture.
  const { checkNativeImport } = await import('./chatwork-native-import-synthetic.mjs');
  await checkNativeImport({ phase, prisma, app, root });
} catch (err) {
  // Do not print Prisma connection strings, response bodies, paths or dumps.
  if (err?.code === 'ERR_ASSERTION') {
    const frame = String(err.stack ?? '').match(/chatwork-(?:single-room|native-import)-synthetic\.mjs:[0-9]+:[0-9]+/);
    console.error('SYNTHETIC_CHECK_FAILED', frame?.[0] ?? 'assertion');
  } else {
    console.error('SYNTHETIC_CHECK_FAILED', err?.name ?? 'Error');
  }
  process.exitCode = 1;
} finally {
  await app?.close();
  await prisma.$disconnect();
}
