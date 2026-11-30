import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, getConnection, initializeDatabase, projectsDb, sessionTurnsDb, sessionsDb } from '@/modules/database/index.js';
import { chatRunRegistry } from '@/modules/websocket/services/chat-run-registry.service.js';
import { broadcastSessionUpserted } from '@/modules/websocket/services/session-upsert-broadcast.service.js';
import { connectedClients, setConnectionUserId } from '@/modules/websocket/services/websocket-state.service.js';

// Phase 1.2: a project is common (everyone) or private (its owner), and its
// sessions inherit that. A private project and its chats answer like ones
// that do not exist.

async function withDatabase(runTest: (users: { alice: number; bob: number }) => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'workspace-access-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();
  const insert = getConnection().prepare("INSERT INTO users (username, password_hash) VALUES (?, 'x')");
  const alice = Number(insert.run('alice').lastInsertRowid);
  const bob = Number(insert.run('bob').lastInsertRowid);

  try {
    await runTest({ alice, bob });
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

/** Seeds a common project and Alice's private one, each with a chat. */
function seed(alice: number) {
  const common = projectsDb.createProject('/workspace/shared', 'Shared', { ownerUserId: alice });
  const secret = projectsDb.createProject('/workspace/shared', 'Alice only', { ownerUserId: alice, visibility: 'private' });
  sessionsDb.createAppSession('common-chat', 'claude', '/workspace/shared', 'Common chat', common.project_id);
  sessionsDb.createAppSession('secret-chat', 'claude', '/workspace/shared', 'Secret chat', secret.project_id);
  return { common, secret };
}

test('a private project session upsert reaches its owner only; a common one reaches everyone', async () => {
  await withDatabase(async ({ alice, bob }) => {
    seed(alice);
    const connect = (userId: number | null) => {
      const frames: string[] = [];
      const client = { readyState: 1, send: (data: string) => { frames.push(data); } };
      connectedClients.add(client);
      setConnectionUserId(client, userId);
      return { client, frames };
    };
    const aliceConnection = connect(alice);
    const bobConnection = connect(bob);
    const anonymous = connect(null);

    try {
      await broadcastSessionUpserted('secret-chat');
      await broadcastSessionUpserted('common-chat');
      const sessionIds = (frames: string[]) => frames.map((frame) => JSON.parse(frame).sessionId);
      assert.deepEqual(sessionIds(aliceConnection.frames), ['secret-chat', 'common-chat']);
      assert.deepEqual(sessionIds(bobConnection.frames), ['common-chat']);
      assert.deepEqual(sessionIds(anonymous.frames), ['common-chat']);
    } finally {
      for (const { client } of [aliceConnection, bobConnection, anonymous]) connectedClients.delete(client);
    }
  });
});

test('a run started with a turn journals who sent what', async () => {
  await withDatabase(({ alice }) => {
    seed(alice);
    const run = chatRunRegistry.startRun({
      appSessionId: 'common-chat', provider: 'claude', providerSessionId: null, connection: null,
      userId: alice, turn: { content: 'ship it', source: 'chat', attachmentCount: 1 },
    });
    assert.ok(run);
    // A run refused because one is in progress journals nothing.
    assert.equal(chatRunRegistry.startRun({
      appSessionId: 'common-chat', provider: 'claude', providerSessionId: null, connection: null,
      userId: alice, turn: { content: 'second', source: 'chat', attachmentCount: 0 },
    }), null);
    chatRunRegistry.completeRunIfCurrent(run, { exitCode: 0 });
    const turns = sessionTurnsDb.listForSession('common-chat');
    assert.deepEqual(turns.map((turn) => [turn.username, turn.content, turn.source, turn.attachment_count]), [['alice', 'ship it', 'chat', 1]]);
  });
});

test('a run journals the whole assistant replies of its turn, not the deltas', async () => {
  await withDatabase(({ alice }) => {
    seed(alice);
    const run = chatRunRegistry.startRun({
      appSessionId: 'common-chat', provider: 'claude', providerSessionId: null, connection: null,
      userId: alice, turn: { content: 'summarize', source: 'chat', attachmentCount: 0 },
    });
    assert.ok(run);
    run.writer.send({ kind: 'stream_delta', provider: 'claude', sessionId: 'common-chat', content: 'Sum' });
    run.writer.send({ kind: 'text', role: 'assistant', provider: 'claude', sessionId: 'common-chat', content: 'Summary done.' });
    run.writer.send({ kind: 'text', role: 'user', provider: 'claude', sessionId: 'common-chat', content: 'echo' });
    chatRunRegistry.completeRunIfCurrent(run, { exitCode: 0 });

    assert.deepEqual(sessionTurnsDb.listRepliesForSession('common-chat').map((reply) => reply.content), ['Summary done.']);
  });
});
