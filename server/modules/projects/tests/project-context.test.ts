import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, projectsDb } from '@/modules/database/index.js';
import {
  buildProjectContextPrompt,
  getProjectContext,
  saveProjectContext,
} from '@/modules/projects/services/project-context.service.js';
import { AppError } from '@/shared/utils.js';

// Phase 1.5: a project's shared context lives in Workspace, per project (not
// per directory), and is handed to every run.

async function withDatabase(runTest: () => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'project-context-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();
  try {
    await runTest();
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

const rejects = (fn: () => unknown, code: string) =>
  assert.throws(fn, (error: unknown) => error instanceof AppError && error.code === code);

test('two projects over one directory keep separate contexts', async () => {
  await withDatabase(() => {
    const product = projectsDb.createProject('/workspace/shared', 'Product');
    const ops = projectsDb.createProject('/workspace/shared', 'Ops');

    assert.deepEqual(getProjectContext(product.project_id), { projectId: product.project_id, content: '', updatedAt: null, updatedBy: null });
    const saved = saveProjectContext(product.project_id, null, 'Release on Thursdays.', null);
    assert.equal(saved.content, 'Release on Thursdays.');
    assert.ok(saved.updatedAt);

    assert.equal(getProjectContext(ops.project_id).content, '');
    assert.equal(buildProjectContextPrompt(ops.project_id), null);
    const prompt = buildProjectContextPrompt(product.project_id) ?? '';
    assert.match(prompt, /^# Workspace project context: Product/);
    assert.match(prompt, /Release on Thursdays\.$/);
  });
});

test('a save from a stale editor is refused, and an empty save clears the context', async () => {
  await withDatabase(async () => {
    const project = projectsDb.createProject('/workspace/a', 'A');
    const first = saveProjectContext(project.project_id, null, 'v1', null);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = saveProjectContext(project.project_id, null, 'v2', first.updatedAt);
    assert.equal(second.content, 'v2');

    // Someone opened v1 and saves without seeing v2.
    rejects(() => saveProjectContext(project.project_id, null, 'v1 edited', first.updatedAt), 'PROJECT_CONTEXT_CONFLICT');
    rejects(() => saveProjectContext(project.project_id, null, 'x'.repeat(33 * 1024), second.updatedAt), 'PROJECT_CONTEXT_TOO_LARGE');
    rejects(() => getProjectContext('missing-project'), 'PROJECT_NOT_FOUND');

    const cleared = saveProjectContext(project.project_id, null, '   ', second.updatedAt);
    assert.deepEqual([cleared.content, cleared.updatedAt], ['', null]);
    assert.equal(buildProjectContextPrompt(project.project_id), null);
  });
});

test('deleting a project removes its context', async () => {
  await withDatabase(() => {
    const project = projectsDb.createProject('/workspace/b', 'B');
    saveProjectContext(project.project_id, null, 'gone with the project', null);
    projectsDb.deleteProjectById(project.project_id);
    assert.equal(buildProjectContextPrompt(project.project_id), null);
  });
});
