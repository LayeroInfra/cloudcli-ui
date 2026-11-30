import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { Request } from 'express';

import { closeConnection, getConnection, initializeDatabase, projectsDb, sessionsDb } from '@/modules/database/index.js';
import { createWorkspaceAccessGuard } from '@/modules/workspace-access/workspace-access.middleware.js';
import { canViewSession } from '@/modules/workspace-access/services/workspace-access.service.js';
import { AppError } from '@/shared/utils.js';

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

function runGuard(req: Partial<Request>): unknown {
  let outcome: unknown = 'not called';
  createWorkspaceAccessGuard()(
    { path: '/', query: {}, body: {}, ...req } as Request,
    {} as never,
    (error?: unknown) => { outcome = error ?? 'next'; },
  );
  return outcome;
}

test('projects are common by default; private needs an owner', async () => {
  await withDatabase(({ alice }) => {
    assert.equal(projectsDb.createProject('/workspace/a').visibility, 'common');
    assert.equal(projectsDb.createProject('/workspace/b', null, { visibility: 'private' }).visibility, 'common');
    const owned = projectsDb.createProject('/workspace/c', null, { ownerUserId: alice, visibility: 'private' });
    assert.equal(owned.visibility, 'private');
    assert.equal(owned.owner_user_id, alice);
  });
});

test('the guard answers 404 for a hidden project or session id in path, query or body', async () => {
  await withDatabase(({ alice, bob }) => {
    const { common, secret } = seed(alice);
    const user = (id: number) => ({ user: { id } } as unknown as Partial<Request>);

    for (const req of [
      { path: `/${secret.project_id}/sessions` },
      { path: '/files', query: { projectId: secret.project_id } },
      { path: '/sessions/secret-chat/messages' },
      { path: '/sessions', body: { sessionId: 'secret-chat' } },
    ]) {
      const outcome = runGuard({ ...user(bob), ...req } as Partial<Request>);
      assert.ok(outcome instanceof AppError, JSON.stringify(req));
      assert.equal(outcome.statusCode, 404);
      assert.equal(runGuard({ ...user(alice), ...req } as Partial<Request>), 'next');
    }

    assert.equal(runGuard({ ...user(bob), path: `/${common.project_id}/sessions` }), 'next');
    assert.equal(runGuard({ ...user(bob), path: '/sessions/common-chat/messages' }), 'next');
    assert.equal(runGuard({ ...user(bob), path: '/sessions/does-not-exist' }), 'next');
    assert.equal((runGuard({ ...user(bob), path: `/${secret.project_id}` }) as AppError).code, 'PROJECT_NOT_FOUND');
  });
});

test('sessions inherit their project visibility', async () => {
  await withDatabase(({ alice, bob }) => {
    seed(alice);
    const secretChat = sessionsDb.getSessionById('secret-chat')!;
    assert.equal(canViewSession(alice, secretChat), true);
    assert.equal(canViewSession(bob, secretChat), false);
    assert.equal(canViewSession(bob, sessionsDb.getSessionById('common-chat')!), true);
  });
});
