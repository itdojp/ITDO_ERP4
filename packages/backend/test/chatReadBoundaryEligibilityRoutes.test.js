import assert from 'node:assert/strict';
import test from 'node:test';

import { prismaChatThreadRepository } from '../dist/adapters/chat/prismaChatThreadAdapter.js';
import { buildServer } from '../dist/server.js';

const headers = {
  'x-user-id': 'user-1',
  'x-roles': 'user',
  'x-project-ids': 'project-1',
};
const url = '/chat-rooms/room-1/read-boundary-eligibility';

async function withServer(stub, run) {
  const previousAuthMode = process.env.AUTH_MODE;
  const original = prismaChatThreadRepository.listReadBoundaryEligibility;
  process.env.AUTH_MODE = 'header';
  prismaChatThreadRepository.listReadBoundaryEligibility = stub;
  try {
    const server = await buildServer({ logger: false });
    try {
      await run(server);
    } finally {
      await server.close();
    }
  } finally {
    prismaChatThreadRepository.listReadBoundaryEligibility = original;
    if (previousAuthMode === undefined) delete process.env.AUTH_MODE;
    else process.env.AUTH_MODE = previousAuthMode;
  }
}

test('read boundary eligibility returns only complete ordered metadata', async () => {
  const calls = [];
  await withServer(
    async (input) => {
      calls.push(input);
      return [
        {
          messageId: 'history',
          readBoundaryEligible: false,
          body: 'must not leak',
        },
        {
          messageId: 'live',
          readBoundaryEligible: true,
          roomId: 'must not leak',
        },
      ];
    },
    async (server) => {
      const response = await server.inject({
        method: 'POST',
        url,
        headers,
        payload: { messageIds: ['live', 'history'] },
      });
      assert.equal(response.statusCode, 200, response.body);
      assert.deepEqual(response.json(), {
        items: [
          { messageId: 'live', readBoundaryEligible: true },
          { messageId: 'history', readBoundaryEligible: false },
        ],
      });
      assert.equal(calls.length, 1);
      assert.equal(calls[0].roomId, 'room-1');
      assert.equal(calls[0].actor.userId, 'user-1');
      assert.deepEqual(calls[0].messageIds, ['live', 'history']);
    },
  );
});

test('read boundary eligibility rejects invalid IDs before repository access', async () => {
  await withServer(
    async () => assert.fail('invalid input reached repository'),
    async (server) => {
      for (const payload of [
        {},
        { messageIds: [] },
        { messageIds: ['x', 'x'] },
        { messageIds: [1] },
        { messageIds: 'x' },
        { messageIds: [' x'] },
        { messageIds: ['x\n'] },
        { messageIds: ['x'], extra: true },
        { messageIds: Array.from({ length: 101 }, (_, i) => 'id-' + i) },
      ]) {
        const response = await server.inject({
          method: 'POST',
          url,
          headers,
          payload,
        });
        assert.equal(response.statusCode, 400, response.body);
      }
    },
  );
});

test('read boundary eligibility collapses unavailable/incomplete/invalid metadata to same 404', async () => {
  for (const value of [
    null,
    [],
    [{ messageId: 'different', readBoundaryEligible: false }],
    [{ messageId: 'live', readBoundaryEligible: 'true' }],
    [
      { messageId: 'live', readBoundaryEligible: false },
      { messageId: 'live', readBoundaryEligible: true },
    ],
  ]) {
    await withServer(
      async () => value,
      async (server) => {
        const response = await server.inject({
          method: 'POST',
          url,
          headers,
          payload: { messageIds: ['live'] },
        });
        assert.equal(response.statusCode, 404, response.body);
        assert.equal(response.json().error, 'not_found');
      },
    );
  }
});
