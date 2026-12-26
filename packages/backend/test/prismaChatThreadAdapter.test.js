import assert from 'node:assert/strict';
import test from 'node:test';

import { createPrismaChatThreadRepository } from '../dist/adapters/chat/prismaChatThreadAdapter.js';

const now = new Date('2026-08-08T00:00:00.000Z');
const actor = {
  userId: 'user-1',
  roles: ['user'],
  projectIds: ['project-1'],
  groupIds: [],
  groupAccountIds: [],
};

function root(id, replies = []) {
  return {
    id,
    roomId: 'room-1',
    messageType: 'text',
    parentMessageId: null,
    threadRootId: null,
    userId: 'user-1',
    body: `Synthetic ${id}`,
    tags: null,
    reactions: null,
    mentions: null,
    mentionsAll: false,
    ackRequest: null,
    attachments: [],
    createdAt: now,
    createdBy: 'user-1',
    updatedAt: now,
    updatedBy: 'user-1',
    deletedAt: null,
    deletedReason: null,
    _count: { threadReplies: replies.length },
    threadReplies: replies.map((createdAt) => ({ createdAt })),
  };
}

test('root timeline applies root/deletion predicates before the bounded query without N+1 calls', async () => {
  const calls = [];
  const rows = [
    root('root-1', [new Date('2026-08-08T00:01:00.000Z')]),
    root('root-2'),
    root('root-3'),
    root('root-4'),
    root('root-5'),
  ];
  const tx = {
    chatRoom: {
      async findUnique() {
        calls.push(['roomAcl']);
        return {
          id: 'room-1',
          type: 'company',
          projectId: null,
          isOfficial: true,
          groupId: null,
          viewerGroupIds: null,
          posterGroupIds: null,
          deletedAt: null,
          allowExternalUsers: false,
        };
      },
    },
    chatMessage: {
      async findMany(input) {
        calls.push(['roots', input]);
        return rows;
      },
      async groupBy() {
        calls.push(['aggregates']);
        return [
          {
            threadRootId: 'root-1',
            _count: { _all: 1 },
            _max: { createdAt: new Date('2026-08-08T00:01:00.000Z') },
          },
        ];
      },
    },
    chatAckRequest: {
      async findMany() {
        calls.push(['ackRequests']);
        return [];
      },
    },
    chatAck: {
      async findMany() {
        throw new Error('ack rows must not be queried without requests');
      },
    },
    chatAttachment: {
      async findMany() {
        calls.push(['attachments']);
        return [];
      },
    },
  };
  const host = {
    async $transaction(operation, options) {
      assert.equal(options.isolationLevel, 'RepeatableRead');
      return operation(tx);
    },
  };
  const repository = createPrismaChatThreadRepository(host);
  const result = await repository.listRootTimeline({
    roomId: 'room-1',
    actor,
    limit: 50,
    before: new Date('2026-08-09T00:00:00.000Z'),
    tag: 'tag-a',
    query: 'synthetic',
  });
  assert.deepEqual(
    calls.map(([kind]) => kind),
    ['roomAcl', 'roots', 'ackRequests', 'attachments', 'aggregates'],
  );
  assert.deepEqual(calls[1][1].where, {
    roomId: 'room-1',
    parentMessageId: null,
    threadRootId: null,
    deletedAt: null,
    createdAt: { lt: new Date('2026-08-09T00:00:00.000Z') },
    tags: { array_contains: ['tag-a'] },
    OR: [
      { body: { contains: 'synthetic', mode: 'insensitive' } },
      {
        threadReplies: {
          some: {
            deletedAt: null,
            body: { contains: 'synthetic', mode: 'insensitive' },
          },
        },
      },
    ],
  });
  assert.equal(calls[1][1].take, 50);
  assert.deepEqual(
    result.map((entry) => entry.replyCount),
    [1, 0, 0, 0, 0],
  );
});

test('knowledge-share summaries bind to exact requested root IDs without timeline hydration', async () => {
  const calls = [];
  const tx = {
    chatRoom: {
      async findUnique() {
        calls.push(['roomAcl']);
        return {
          id: 'room-1',
          type: 'company',
          projectId: null,
          isOfficial: true,
          groupId: null,
          viewerGroupIds: null,
          posterGroupIds: null,
          deletedAt: null,
          allowExternalUsers: false,
        };
      },
    },
    knowledgeShare: {
      async findMany(input) {
        calls.push(['knowledgeShares', input]);
        return [
          {
            id: 'share-revoked',
            chatMessageId: 'root-2',
            status: 'revoked',
            version: 3,
          },
          {
            id: 'share-posted',
            chatMessageId: 'root-1',
            status: 'posted',
            version: 2,
          },
        ];
      },
    },
    chatAckRequest: {
      async findMany() {
        throw new Error('summary lookup must not hydrate ACK requests');
      },
    },
    chatAttachment: {
      async findMany() {
        throw new Error('summary lookup must not hydrate attachments');
      },
    },
    chatMessage: {
      async findMany() {
        throw new Error('summary lookup must not rerun the timeline query');
      },
      async groupBy() {
        throw new Error('summary lookup must not aggregate replies');
      },
    },
  };
  const repository = createPrismaChatThreadRepository({
    async $transaction(operation, options) {
      assert.equal(options.isolationLevel, 'RepeatableRead');
      return operation(tx);
    },
  });

  const result = await repository.listKnowledgeShareSummaries({
    roomId: 'room-1',
    actor,
    messageIds: ['root-1', 'root-3', 'root-2'],
  });

  assert.deepEqual(
    calls.map(([kind]) => kind),
    ['roomAcl', 'knowledgeShares'],
  );
  assert.deepEqual(calls[1][1], {
    where: {
      destinationRoomId: 'room-1',
      chatMessageId: { in: ['root-1', 'root-3', 'root-2'] },
      status: { in: ['posted', 'revoked'] },
      chatMessage: {
        is: {
          roomId: 'room-1',
          parentMessageId: null,
          threadRootId: null,
          deletedAt: null,
        },
      },
    },
    select: {
      id: true,
      chatMessageId: true,
      status: true,
      version: true,
    },
  });
  assert.deepEqual(result, [
    {
      messageId: 'root-1',
      shareId: 'share-posted',
      status: 'posted',
      version: 2,
      schemaVersion: 1,
    },
    {
      messageId: 'root-2',
      shareId: 'share-revoked',
      status: 'revoked',
      version: 3,
      schemaVersion: 1,
    },
  ]);
});

test('knowledge-share summaries fail closed before share lookup after a room becomes external-facing', async () => {
  let shareLookupCount = 0;
  const repository = createPrismaChatThreadRepository({
    async $transaction(operation) {
      return operation({
        chatRoom: {
          async findUnique() {
            return {
              id: 'room-1',
              type: 'company',
              projectId: null,
              isOfficial: true,
              groupId: null,
              viewerGroupIds: null,
              posterGroupIds: null,
              deletedAt: null,
              allowExternalUsers: true,
            };
          },
        },
        chatRoomMember: { findFirst: async () => ({ role: 'member' }) },
        knowledgeShare: {
          async findMany() {
            shareLookupCount += 1;
            return [];
          },
        },
      });
    },
  });

  const result = await repository.listKnowledgeShareSummaries({
    roomId: 'room-1',
    actor,
    messageIds: ['root-1'],
  });

  assert.equal(result, null);
  assert.equal(shareLookupCount, 0);
});

test('root timeline returns null before reading messages when same-snapshot read ACL is denied', async () => {
  const calls = [];
  const tx = {
    chatRoom: {
      async findUnique() {
        calls.push('roomAcl');
        return {
          id: 'room-1',
          type: 'company',
          projectId: null,
          isOfficial: true,
          groupId: null,
          viewerGroupIds: ['group-hidden'],
          posterGroupIds: null,
          deletedAt: null,
          allowExternalUsers: false,
        };
      },
    },
    chatMessage: {
      async findMany() {
        calls.push('roots');
        return [];
      },
    },
  };
  const repository = createPrismaChatThreadRepository({
    async $transaction(operation, options) {
      assert.equal(options.isolationLevel, 'RepeatableRead');
      return operation(tx);
    },
  });

  const result = await repository.listRootTimeline({
    roomId: 'room-1',
    actor,
    limit: 50,
  });

  assert.equal(result, null);
  assert.deepEqual(calls, ['roomAcl']);
});

test('project root timeline preserves canonical project claims and requires an active project before message/share reads', async () => {
  const testCases = [
    {
      label: 'canonical project claim without a ProjectMember row',
      requestActor: actor,
      project: { id: 'project-1' },
      expected: [],
      expectedCalls: ['roomAcl', 'activeProject', 'roots'],
    },
    {
      label: 'admin with deleted project',
      requestActor: { ...actor, roles: ['admin'], projectIds: [] },
      project: null,
      expected: null,
      expectedCalls: ['roomAcl', 'activeProject'],
    },
  ];

  for (const testCase of testCases) {
    const calls = [];
    const tx = {
      chatRoom: {
        async findUnique() {
          calls.push('roomAcl');
          return {
            id: 'room-1',
            type: 'project',
            projectId: 'project-1',
            isOfficial: true,
            groupId: null,
            viewerGroupIds: null,
            posterGroupIds: null,
            deletedAt: null,
            allowExternalUsers: false,
          };
        },
      },
      project: {
        async findFirst(input) {
          calls.push('activeProject');
          assert.deepEqual(input.where, {
            id: 'project-1',
            deletedAt: null,
          });
          return testCase.project;
        },
      },
      chatMessage: {
        async findMany() {
          calls.push('roots');
          return [];
        },
      },
      knowledgeShare: {
        async findMany() {
          throw new Error('empty pages must not query KnowledgeShare');
        },
      },
    };
    const repository = createPrismaChatThreadRepository({
      async $transaction(operation, options) {
        assert.equal(options.isolationLevel, 'RepeatableRead');
        return operation(tx);
      },
    });

    const result = await repository.listRootTimeline({
      roomId: 'room-1',
      actor: testCase.requestActor,
      limit: 50,
    });

    assert.deepEqual(result, testCase.expected, testCase.label);
    assert.deepEqual(calls, testCase.expectedCalls, testCase.label);
  }
});

test('reply creation rechecks the active root, same room, and post ACL in one transaction', async () => {
  const calls = [];
  const createdRow = {
    ...root('reply-1'),
    parentMessageId: 'root-1',
    threadRootId: 'root-1',
  };
  delete createdRow._count;
  delete createdRow.threadReplies;
  const tx = {
    async $queryRaw(query) {
      if (/FROM "ChatMessage" AS root/.test(query.text)) {
        calls.push(['rootLock', query]);
        return [{ id: 'root-1', roomId: 'room-1' }];
      }
      if (/FROM "ChatRoom" AS room/.test(query.text)) {
        calls.push(['roomLock', query]);
        return [
          {
            id: 'room-1',
            type: 'project',
            projectId: 'project-1',
            isOfficial: true,
          },
        ];
      }
      if (/FROM "Project" AS project/.test(query.text)) {
        calls.push(['projectLock', query]);
        return [{ id: 'project-1' }];
      }
      if (/FROM "ChatRoomMember" AS member/.test(query.text)) {
        calls.push(['memberLock', query]);
        return [{ id: 'member-1' }];
      }
      throw new Error(`Unexpected lock query: ${query.text}`);
    },
    chatMessage: {
      async create(input) {
        calls.push(['create', input]);
        return createdRow;
      },
    },
    chatRoom: {
      async findUnique() {
        calls.push(['accessRoom']);
        return {
          id: 'room-1',
          type: 'project',
          projectId: 'project-1',
          isOfficial: true,
          groupId: null,
          viewerGroupIds: null,
          posterGroupIds: null,
          deletedAt: null,
          allowExternalUsers: false,
        };
      },
    },
    chatAckRequest: { findMany: async () => [] },
    chatAck: { findMany: async () => [] },
    chatAttachment: { findMany: async () => [] },
  };
  const host = {
    async $transaction(operation, options) {
      assert.equal(options.isolationLevel, 'ReadCommitted');
      return operation(tx);
    },
  };
  const repository = createPrismaChatThreadRepository(host);
  const result = await repository.createReply({
    rootMessageId: 'root-1',
    expectedRoomId: 'room-1',
    actor: {
      userId: 'user-1',
      roles: ['user'],
      projectIds: ['project-1'],
      groupIds: [],
      groupAccountIds: [],
    },
    draft: {
      body: 'Synthetic reply',
      mentions: {},
      mentionsAll: false,
    },
  });
  assert.equal(result.message.parentMessageId, 'root-1');
  assert.equal(result.message.threadRootId, 'root-1');
  assert.deepEqual(
    calls.slice(0, 6).map(([kind]) => kind),
    [
      'rootLock',
      'roomLock',
      'projectLock',
      'memberLock',
      'accessRoom',
      'create',
    ],
  );
  const [rootLock, roomLock, projectLock, memberLock] = calls;
  assert.match(rootLock[1].text, /FROM "ChatMessage" AS root/);
  assert.match(rootLock[1].text, /root\."parentMessageId" IS NULL/);
  assert.match(rootLock[1].text, /root\."threadRootId" IS NULL/);
  assert.match(rootLock[1].text, /root\."deletedAt" IS NULL/);
  assert.match(rootLock[1].text, /FOR UPDATE/);
  assert.deepEqual(rootLock[1].values, ['root-1']);
  assert.match(roomLock[1].text, /FROM "ChatRoom" AS room/);
  assert.match(roomLock[1].text, /room\."deletedAt" IS NULL/);
  assert.match(roomLock[1].text, /FOR SHARE/);
  assert.deepEqual(roomLock[1].values, ['room-1']);
  assert.match(memberLock[1].text, /FROM "ChatRoomMember" AS member/);
  assert.match(memberLock[1].text, /member\."deletedAt" IS NULL/);
  assert.match(memberLock[1].text, /FOR SHARE/);
  assert.deepEqual(memberLock[1].values, ['room-1', 'user-1']);
  assert.match(projectLock[1].text, /FROM "Project" AS project/);
  assert.match(projectLock[1].text, /project\."deletedAt" IS NULL/);
  assert.match(projectLock[1].text, /FOR SHARE/);
  assert.deepEqual(projectLock[1].values, ['project-1']);
  assert.equal(calls[5][1].data.roomId, 'room-1');
  assert.equal(calls[5][1].data.parentMessageId, 'root-1');
});

test('reply creation fails closed after locks when the root, room, or current post ACL is unavailable', async () => {
  for (const testCase of [
    { label: 'missing root', rootRows: [] },
    { label: 'inactive room', roomRows: [] },
    { label: 'stale post ACL', accessProjectId: 'project-2' },
    { label: 'inactive project', projectRows: [] },
  ]) {
    let created = false;
    const calls = [];
    const tx = {
      async $queryRaw(query) {
        if (/FROM "ChatMessage" AS root/.test(query.text)) {
          calls.push('rootLock');
          return testCase.rootRows ?? [{ id: 'root-1', roomId: 'room-1' }];
        }
        if (/FROM "ChatRoom" AS room/.test(query.text)) {
          calls.push('roomLock');
          return (
            testCase.roomRows ?? [
              {
                id: 'room-1',
                type: 'project',
                projectId: 'project-1',
                isOfficial: true,
              },
            ]
          );
        }
        if (/FROM "Project" AS project/.test(query.text)) {
          calls.push('projectLock');
          return testCase.projectRows ?? [{ id: 'project-1' }];
        }
        if (/FROM "ChatRoomMember" AS member/.test(query.text)) {
          calls.push('memberLock');
          return [{ id: 'member-1' }];
        }
        throw new Error(`Unexpected lock query: ${query.text}`);
      },
      chatMessage: {
        create: async () => {
          created = true;
          return root('unexpected');
        },
      },
      chatRoom: {
        findUnique: async () => ({
          id: 'room-1',
          type: 'project',
          projectId: testCase.accessProjectId ?? 'project-1',
          isOfficial: true,
          groupId: null,
          viewerGroupIds: null,
          posterGroupIds: null,
          deletedAt: null,
          allowExternalUsers: false,
        }),
      },
    };
    const repository = createPrismaChatThreadRepository({
      $transaction: async (operation) => operation(tx),
    });
    const result = await repository.createReply({
      rootMessageId: 'root-1',
      expectedRoomId: 'room-1',
      actor: {
        userId: 'user-1',
        roles: ['user'],
        projectIds: ['project-1'],
        groupIds: [],
        groupAccountIds: [],
      },
      draft: { body: 'Synthetic', mentions: {}, mentionsAll: false },
    });
    assert.equal(result, null, testCase.label);
    assert.equal(created, false, testCase.label);
    if (testCase.label === 'stale post ACL') {
      assert.deepEqual(calls, [
        'rootLock',
        'roomLock',
        'projectLock',
        'memberLock',
      ]);
    }
    if (testCase.label === 'inactive project') {
      assert.deepEqual(calls, ['rootLock', 'roomLock', 'projectLock']);
    }
  }
});

test('reply preparation rejects an inactive project before returning a target', async () => {
  const calls = [];
  const tx = {
    chatMessage: {
      async findFirst() {
        calls.push('root');
        return { id: 'root-1', roomId: 'room-1' };
      },
    },
    chatRoom: {
      async findUnique() {
        calls.push('roomAcl');
        return {
          id: 'room-1',
          type: 'project',
          projectId: 'project-1',
          isOfficial: true,
          groupId: null,
          viewerGroupIds: null,
          posterGroupIds: null,
          deletedAt: null,
          allowExternalUsers: false,
        };
      },
    },
    project: {
      async findFirst() {
        calls.push('activeProject');
        return null;
      },
    },
  };
  const repository = createPrismaChatThreadRepository({
    async $transaction(operation, options) {
      assert.equal(options.isolationLevel, 'RepeatableRead');
      return operation(tx);
    },
  });

  const result = await repository.prepareReply({
    rootMessageId: 'root-1',
    expectedRoomId: 'room-1',
    actor,
  });

  assert.equal(result, null);
  assert.deepEqual(calls, ['root', 'roomAcl', 'activeProject']);
});

test('reply creation normalizes a concurrent root-state check violation', async () => {
  const repository = createPrismaChatThreadRepository({
    async $transaction() {
      throw {
        code: 'P2004',
        meta: {
          database_error: {
            code: '23514',
            message:
              'chat reply parent must be an active root in the same room',
            constraint: 'ChatMessage_reply_parent_active_root',
          },
        },
      };
    },
  });
  const result = await repository.createReply({
    rootMessageId: 'root-1',
    actor: {
      userId: 'user-1',
      roles: ['user'],
      projectIds: [],
      groupIds: [],
      groupAccountIds: [],
    },
    draft: { body: 'Synthetic', mentions: {}, mentionsAll: false },
  });
  assert.equal(result, null);
});

test('reply creation recognizes the Prisma string form of the active-root constraint', async () => {
  const repository = createPrismaChatThreadRepository({
    async $transaction() {
      throw {
        code: 'P2004',
        meta: {
          database_error:
            'ERROR: chat reply parent must be an active root in the same room (SQLSTATE 23514, CONSTRAINT ChatMessage_reply_parent_active_root)',
        },
      };
    },
  });
  const result = await repository.createReply({
    rootMessageId: 'root-1',
    actor: {
      userId: 'user-1',
      roles: ['user'],
      projectIds: [],
      groupIds: [],
      groupAccountIds: [],
    },
    draft: { body: 'Synthetic', mentions: {}, mentionsAll: false },
  });
  assert.equal(result, null);
});

test('reply creation recognizes the Prisma adapter top-level active-root error', async () => {
  const repository = createPrismaChatThreadRepository({
    async $transaction() {
      throw new Error(
        'Invalid prisma.chatMessage.create() invocation: Database error. Code: 23514. Message: chat reply parent must be an active root in the same room',
      );
    },
  });
  const result = await repository.createReply({
    rootMessageId: 'root-1',
    actor: {
      userId: 'user-1',
      roles: ['user'],
      projectIds: [],
      groupIds: [],
      groupAccountIds: [],
    },
    draft: { body: 'Synthetic', mentions: {}, mentionsAll: false },
  });
  assert.equal(result, null);
});

test('thread page uses one read snapshot for identity, access, root, and replies', async () => {
  const calls = [];
  const rootRow = root('root-1', [new Date('2026-08-08T00:01:00.000Z')]);
  const replyRow = {
    ...root('reply-1'),
    parentMessageId: 'root-1',
    threadRootId: 'root-1',
  };
  delete replyRow._count;
  delete replyRow.threadReplies;
  const tx = {
    chatMessage: {
      async findUnique(input) {
        calls.push(['identity', input]);
        return {
          id: 'root-1',
          roomId: 'room-1',
          parentMessageId: null,
          threadRootId: null,
        };
      },
      async findFirst(input) {
        calls.push(['root', input]);
        return rootRow;
      },
      async findMany(input) {
        calls.push(['replies', input]);
        return [replyRow];
      },
      async groupBy() {
        calls.push(['aggregates']);
        return [
          {
            threadRootId: 'root-1',
            _count: { _all: 1 },
            _max: { createdAt: new Date('2026-08-08T00:01:00.000Z') },
          },
        ];
      },
    },
    chatRoom: {
      async findUnique() {
        calls.push(['room']);
        return {
          id: 'room-1',
          type: 'company',
          projectId: null,
          isOfficial: true,
          groupId: null,
          viewerGroupIds: null,
          posterGroupIds: null,
          deletedAt: null,
          allowExternalUsers: false,
        };
      },
    },
    chatAckRequest: {
      async findMany() {
        calls.push(['ackRequests']);
        return [];
      },
    },
    chatAck: {
      async findMany() {
        throw new Error('ack rows must not be queried without requests');
      },
    },
    chatAttachment: {
      async findMany() {
        calls.push(['attachments']);
        return [];
      },
    },
    knowledgeShare: {
      async findMany() {
        throw new Error('the legacy thread response must not hydrate shares');
      },
    },
  };
  const host = {
    async $transaction(operation, options) {
      assert.equal(options.isolationLevel, 'RepeatableRead');
      return operation(tx);
    },
  };
  const repository = createPrismaChatThreadRepository(host);
  const result = await repository.withReadSnapshot(async (snapshot) => {
    const identity = await snapshot.resolveMessage('root-1');
    assert.equal(identity.id, 'root-1');
    assert.equal(
      await snapshot.canReadRoom('room-1', {
        userId: 'user-1',
        roles: ['user'],
        projectIds: [],
        groupIds: [],
        groupAccountIds: [],
      }),
      true,
    );
    return snapshot.readThread({
      roomId: 'room-1',
      rootMessageId: 'root-1',
      limit: 10,
    });
  });
  assert.equal(result.root.id, 'root-1');
  assert.equal(Object.hasOwn(result.root, 'knowledgeShare'), false);
  assert.equal(result.replies.length, 1);
  assert.equal(Object.hasOwn(result.replies[0], 'knowledgeShare'), false);
  assert.deepEqual(
    calls.map(([kind]) => kind),
    [
      'identity',
      'room',
      'root',
      'replies',
      'ackRequests',
      'attachments',
      'aggregates',
    ],
  );
});

test('thread snapshot rejects an inactive project before root/share hydration', async () => {
  const calls = [];
  const tx = {
    chatMessage: {
      async findUnique() {
        calls.push('identity');
        return {
          id: 'root-1',
          roomId: 'room-1',
          parentMessageId: null,
          threadRootId: null,
        };
      },
      async findFirst() {
        calls.push('root');
        throw new Error('root must not be read after membership revocation');
      },
    },
    chatRoom: {
      async findUnique() {
        calls.push('roomAcl');
        return {
          id: 'room-1',
          type: 'project',
          projectId: 'project-1',
          isOfficial: true,
          groupId: null,
          viewerGroupIds: null,
          posterGroupIds: null,
          deletedAt: null,
          allowExternalUsers: false,
        };
      },
    },
    project: {
      async findFirst() {
        calls.push('activeProject');
        return null;
      },
    },
    knowledgeShare: {
      async findMany() {
        calls.push('knowledgeShares');
        throw new Error('KnowledgeShare must not be read after revocation');
      },
    },
  };
  const repository = createPrismaChatThreadRepository({
    async $transaction(operation, options) {
      assert.equal(options.isolationLevel, 'RepeatableRead');
      return operation(tx);
    },
  });

  const result = await repository.withReadSnapshot(async (snapshot) => {
    const identity = await snapshot.resolveMessage('root-1');
    assert.equal(identity.id, 'root-1');
    if (!(await snapshot.canReadRoom(identity.roomId, actor))) return null;
    return snapshot.readThread({
      roomId: identity.roomId,
      rootMessageId: identity.id,
      limit: 10,
    });
  });

  assert.equal(result, null);
  assert.deepEqual(calls, ['identity', 'roomAcl', 'activeProject']);
});

test('read boundary eligibility uses one scoped metadata query in an ACL snapshot', async () => {
  const calls = [];
  const rows = [
    { id: 'history', historicalImport: true, deletedAt: null },
    { id: 'deleted', historicalImport: false, deletedAt: now },
    { id: 'live', historicalImport: false, deletedAt: null },
  ];
  const tx = {
    chatRoom: {
      async findUnique() {
        calls.push('roomAcl');
        return {
          id: 'room-1',
          type: 'company',
          projectId: null,
          isOfficial: true,
          groupId: null,
          viewerGroupIds: null,
          posterGroupIds: null,
          deletedAt: null,
          allowExternalUsers: false,
        };
      },
    },
    chatMessage: {
      async findMany(input) {
        calls.push(input);
        return rows;
      },
    },
  };
  const repository = createPrismaChatThreadRepository({
    async $transaction(operation, options) {
      assert.equal(options.isolationLevel, 'RepeatableRead');
      return operation(tx);
    },
  });
  const input = {
    roomId: 'room-1',
    actor,
    messageIds: ['live', 'history', 'deleted'],
  };
  assert.deepEqual(await repository.listReadBoundaryEligibility(input), [
    { messageId: 'live', readBoundaryEligible: true },
    { messageId: 'history', readBoundaryEligible: false },
    { messageId: 'deleted', readBoundaryEligible: false },
  ]);
  assert.deepEqual(calls, [
    'roomAcl',
    {
      where: {
        roomId: 'room-1',
        id: { in: input.messageIds },
        messageType: 'text',
      },
      select: { id: true, historicalImport: true, deletedAt: true },
    },
  ]);
  rows.pop();
  assert.equal(await repository.listReadBoundaryEligibility(input), null);
  assert.equal(
    await repository.listReadBoundaryEligibility({
      ...input,
      messageIds: ['live', 'live'],
    }),
    null,
  );
});

test('read boundary eligibility stops before message lookup for inaccessible room/project', async () => {
  for (const room of [
    null,
    {
      id: 'room-1',
      type: 'project',
      projectId: 'project-1',
      isOfficial: true,
      groupId: null,
      viewerGroupIds: null,
      posterGroupIds: null,
      deletedAt: null,
      allowExternalUsers: false,
    },
  ]) {
    const repository = createPrismaChatThreadRepository({
      async $transaction(operation) {
        return operation({
          chatRoom: { findUnique: async () => room },
          project: { findFirst: async () => null },
          chatMessage: {
            findMany: async () => assert.fail('inaccessible message lookup'),
          },
        });
      },
    });
    assert.equal(
      await repository.listReadBoundaryEligibility({
        roomId: 'room-1',
        actor,
        messageIds: ['live'],
      }),
      null,
    );
  }
});
