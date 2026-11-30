import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, getConnection, initializeDatabase, projectsDb, sessionPinsDb, sessionsDb } from '@/modules/database/index.js';
import { setProjectVisibility } from '@/modules/projects/services/project-management.service.js';
import { getProjectsWithSessions } from '@/modules/projects/services/projects-with-sessions-fetch.service.js';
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

test('listings show a private project and its chats to the owner only', async () => {
  await withDatabase(async ({ alice, bob }) => {
    const { secret } = seed(alice);

    const names = async (userId: number) =>
      (await getProjectsWithSessions({ viewerUserId: userId, skipSynchronization: true })).map((project) => project.displayName);
    assert.deepEqual(await names(alice), ['Shared', 'Alice only']);
    assert.deepEqual(await names(bob), ['Shared']);

    const recent = (userId: number) => sessionsDb.getRecentSessionsPage(50, 0, userId);
    assert.deepEqual(recent(alice).sessions.map((row) => row.session_id).sort(), ['common-chat', 'secret-chat']);
    assert.deepEqual(recent(bob).sessions.map((row) => row.session_id), ['common-chat']);
    assert.equal(recent(bob).total, 1);

    sessionsDb.updateSessionIsArchived('secret-chat', true);
    assert.deepEqual(sessionsDb.getArchivedSessions(bob), []);
    assert.equal(sessionsDb.getArchivedSessions(alice).length, 1);
    sessionsDb.updateSessionIsArchived('secret-chat', false);

    // Bob pinned the chat while the project was common; it disappears once private.
    projectsDb.updateProjectVisibilityById(secret.project_id, 'common');
    sessionPinsDb.setPinned(bob, 'secret-chat', true);
    assert.equal(sessionPinsDb.list(bob).length, 1);
    projectsDb.updateProjectVisibilityById(secret.project_id, 'private');
    assert.equal(sessionPinsDb.list(bob).length, 0);
  });
});

test('only the owner changes visibility; ownerless projects stay common', async () => {
  await withDatabase(({ alice, bob }) => {
    const owned = projectsDb.createProject('/workspace/owned', 'Owned', { ownerUserId: alice });
    const historic = projectsDb.createProject('/workspace/historic', 'Historic');

    const reject = (fn: () => unknown, code: string) => assert.throws(fn, (error: unknown) => error instanceof AppError && error.code === code);
    reject(() => setProjectVisibility(owned.project_id, bob, 'private'), 'PROJECT_VISIBILITY_FORBIDDEN');
    reject(() => setProjectVisibility(historic.project_id, alice, 'private'), 'PROJECT_VISIBILITY_FORBIDDEN');

    assert.equal(setProjectVisibility(owned.project_id, alice, 'private').visibility, 'private');
    // Now hidden from Bob, it answers like a missing project.
    reject(() => setProjectVisibility(owned.project_id, bob, 'common'), 'PROJECT_NOT_FOUND');
    assert.equal(setProjectVisibility(owned.project_id, alice, 'common').visibility, 'common');
  });
});
