import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import Database from 'better-sqlite3';

import { closeConnection, getConnection } from '@/modules/database/connection.js';
import { initializeDatabase } from '@/modules/database/init-db.js';
import { projectsDb } from '@/modules/database/repositories/projects.db.js';
import { sessionsDb } from '@/modules/database/repositories/sessions.db.js';

// Phase 1 of the Workspace data model: a project is a name and a chat list,
// not a directory. Two projects can point at one directory and each lists
// only its own chats.

async function withDatabase(
  runTest: (databasePath: string) => void | Promise<void>,
  seed?: (databasePath: string) => void,
): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'project-shared-path-'));
  const databasePath = path.join(tempDirectory, 'auth.db');

  closeConnection();
  seed?.(databasePath);
  process.env.DATABASE_PATH = databasePath;
  await initializeDatabase();

  try {
    await runTest(databasePath);
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

const SHARED = '/workspace/shared';

test('two projects over one directory keep their own names and chat lists', async () => {
  await withDatabase(() => {
    const first = projectsDb.createProject(SHARED, 'Product');
    const second = projectsDb.createProject(SHARED, 'Ops');
    assert.notEqual(first.project_id, second.project_id);
    assert.deepEqual(
      projectsDb.getProjectPaths().map((row) => [row.custom_project_name, row.project_path]),
      [['Product', SHARED], ['Ops', SHARED]],
    );

    sessionsDb.createAppSession('chat-product', 'claude', SHARED, 'Product chat', first.project_id);
    sessionsDb.createAppSession('chat-ops', 'claude', SHARED, 'Ops chat', second.project_id);

    const listed = (projectId: string) =>
      sessionsDb.getSessionsByProjectIdPage(projectId, 50, 0).map((row) => row.session_id);
    assert.deepEqual(listed(first.project_id), ['chat-product']);
    assert.deepEqual(listed(second.project_id), ['chat-ops']);
    assert.equal(sessionsDb.countSessionsByProjectId(first.project_id), 1);
    assert.equal(sessionsDb.countSessionsByProjectId(second.project_id), 1);

    projectsDb.updateCustomProjectNameById(second.project_id, 'Ops (renamed)');
    assert.equal(projectsDb.getProjectById(first.project_id)?.custom_project_name, 'Product');
  });
});

test('a chat keeps its project when the provider transcript is indexed from disk', async () => {
  await withDatabase(() => {
    const home = projectsDb.createProject(SHARED, 'Home');
    const second = projectsDb.createProject(SHARED, 'Second');

    sessionsDb.createAppSession('app-chat', 'claude', SHARED, 'Started in Second', second.project_id);
    sessionsDb.assignProviderSessionId('app-chat', 'provider-chat');
    // The synchronizer sees only the directory the transcript was written in.
    sessionsDb.createSession('provider-chat', 'claude', SHARED, 'From disk', undefined, undefined, '/t/provider-chat.jsonl');

    assert.equal(sessionsDb.getSessionById('app-chat')?.project_id, second.project_id);
    assert.equal(sessionsDb.countSessionsByProjectId(home.project_id), 0);
  });
});

test('sessions found on disk without a project go to the directory home project', async () => {
  await withDatabase(() => {
    const home = projectsDb.createProject(SHARED, 'Home');
    projectsDb.createProject(SHARED, 'Second');

    sessionsDb.createSession('cli-chat', 'claude', SHARED, 'CLI run');
    sessionsDb.createAppSession('external-run', 'claude', SHARED, 'External API run');

    assert.equal(sessionsDb.getSessionById('cli-chat')?.project_id, home.project_id);
    assert.equal(sessionsDb.getSessionById('external-run')?.project_id, home.project_id);
    assert.equal(projectsDb.getProjectPath(SHARED)?.project_id, home.project_id);
    assert.equal(projectsDb.createProjectPath(SHARED).outcome, 'active_conflict');
    assert.equal(projectsDb.getProjectPaths().length, 2);
  });
});

test('a session that moves to another directory follows that directory home project', async () => {
  await withDatabase(() => {
    const second = projectsDb.createProject(SHARED, 'Second');
    sessionsDb.createAppSession('moving', 'claude', SHARED, 'Moves', second.project_id);
    sessionsDb.assignProviderSessionId('moving', 'moving');

    sessionsDb.createSession('moving', 'claude', '/workspace/other', 'Moves');

    assert.equal(
      sessionsDb.getSessionById('moving')?.project_id,
      projectsDb.getProjectPath('/workspace/other')?.project_id,
    );
  });
});

test('deleting one project removes its chats and leaves the other project over the directory', async () => {
  await withDatabase(() => {
    const first = projectsDb.createProject(SHARED, 'First');
    const second = projectsDb.createProject(SHARED, 'Second');
    sessionsDb.createAppSession('first-chat', 'claude', SHARED, 'x', first.project_id);
    sessionsDb.createAppSession('second-chat', 'claude', SHARED, 'y', second.project_id);

    sessionsDb.deleteSessionsByProjectId(second.project_id);
    projectsDb.deleteProjectById(second.project_id);

    assert.ok(sessionsDb.getSessionById('first-chat'));
    assert.equal(sessionsDb.getSessionById('second-chat'), null);
    assert.equal(projectsDb.getProjectPath(SHARED)?.project_id, first.project_id);
  });
});

test('a fork stays in the project of its source session', async () => {
  await withDatabase(() => {
    projectsDb.createProject(SHARED, 'Home');
    const second = projectsDb.createProject(SHARED, 'Second');
    sessionsDb.createAppSession('source', 'claude', SHARED, 'Source', second.project_id);
    sessionsDb.createForkedSession({
      sessionId: 'fork', provider: 'claude', projectPath: SHARED, customName: 'Fork',
      providerSessionId: 'fork-native', jsonlPath: '/t/fork.jsonl', forkedFromSessionId: 'source',
      projectId: second.project_id, model: null, effort: null,
    });

    assert.equal(sessionsDb.getSessionById('fork')?.project_id, second.project_id);
    assert.deepEqual(sessionsDb.getForkAncestors('fork').map((ancestor) => ancestor.id), ['source']);
  });
});

/**
 * The schema every install had before projects were separated from paths:
 * `project_path` UNIQUE and sessions tied to their project by path.
 */
function seedPathKeyedDatabase(databasePath: string): void {
  const legacy = new Database(databasePath);
  // Off for the seed only: an install can carry a session whose path lost its
  // project row, which is what 's-orphan' stands for.
  legacy.pragma('foreign_keys = OFF');
  legacy.exec(`
    CREATE TABLE projects (
      project_id TEXT PRIMARY KEY NOT NULL,
      project_path TEXT NOT NULL UNIQUE,
      custom_project_name TEXT DEFAULT NULL,
      isStarred BOOLEAN DEFAULT 0,
      isArchived BOOLEAN DEFAULT 0
    );
    CREATE TABLE sessions (
      session_id TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'claude',
      provider_session_id TEXT,
      custom_name TEXT,
      project_path TEXT,
      jsonl_path TEXT,
      model TEXT,
      effort TEXT,
      forked_from_session_id TEXT,
      isArchived BOOLEAN DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (session_id),
      FOREIGN KEY (project_path) REFERENCES projects(project_path) ON DELETE SET NULL ON UPDATE CASCADE
    );
    INSERT INTO projects VALUES ('p-demo', '/workspace/demo', 'Demo app', 1, 0);
    INSERT INTO projects VALUES ('p-docs', '/workspace/docs', NULL, 0, 1);
    INSERT INTO sessions (session_id, provider, provider_session_id, custom_name, project_path, jsonl_path, model, isArchived)
      VALUES ('s-1', 'claude', 's-1', 'First', '/workspace/demo', '/t/s-1.jsonl', 'opus', 0),
             ('s-2', 'codex', 'native-2', 'Second', '/workspace/docs', NULL, NULL, 1),
             ('s-orphan', 'claude', 's-orphan', 'No project row', '/workspace/orphan', NULL, NULL, 0);
  `);
  legacy.close();
}

test('migration keeps historic projects and sessions and gives each session its project id', async () => {
  await withDatabase(() => {
    const db = getConnection();

    assert.deepEqual(projectsDb.getProjectById('p-demo'), {
      project_id: 'p-demo', project_path: '/workspace/demo', custom_project_name: 'Demo app', isStarred: 1, isArchived: 0,
      visibility: 'common', owner_user_id: null,
    });
    assert.equal(projectsDb.getProjectById('p-docs')?.isArchived, 1);

    const s1 = sessionsDb.getSessionById('s-1');
    assert.equal(s1?.project_id, 'p-demo');
    assert.equal(s1?.jsonl_path, '/t/s-1.jsonl');
    assert.equal(s1?.model, 'opus');
    assert.equal(sessionsDb.getSessionById('s-2')?.project_id, 'p-docs');
    assert.equal(sessionsDb.getSessionById('s-2')?.provider_session_id, 'native-2');

    // A session whose path had no project row gets one, as before.
    const orphanProject = projectsDb.getProjectPath('/workspace/orphan');
    assert.ok(orphanProject);
    assert.equal(sessionsDb.getSessionById('s-orphan')?.project_id, orphanProject.project_id);

    // The path is no longer unique: a second project over a historic directory works.
    const second = projectsDb.createProject('/workspace/demo', 'Demo review');
    assert.equal(sessionsDb.countSessionsByProjectId('p-demo'), 1);
    assert.equal(sessionsDb.countSessionsByProjectId(second.project_id), 0);
    assert.equal(projectsDb.getProjectPath('/workspace/demo')?.project_id, 'p-demo');

    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    const fk = db.prepare('PRAGMA foreign_key_list(sessions)').all() as Array<{ table: string; from: string; to: string }>;
    assert.deepEqual(fk.map((row) => [row.from, row.table, row.to]), [['project_id', 'projects', 'project_id']]);
  }, seedPathKeyedDatabase);
});

test('migration is idempotent across restarts', async () => {
  await withDatabase(async () => {
    closeConnection();
    await initializeDatabase();
    assert.equal(sessionsDb.getSessionById('s-1')?.project_id, 'p-demo');
    assert.equal(projectsDb.getProjectPaths().length, 2);
  }, seedPathKeyedDatabase);
});
