import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, getConnection, initializeDatabase, providerTranscriptsDb, sessionsDb } from '@/modules/database/index.js';
import { ensureSessionTranscripts, sweepTranscripts } from '@/modules/workspace-vault/services/transcript-vault.service.js';

// Phase 1.6: one Workspace database holds every transcript, so a session
// continues after the provider account or the server changes.

async function withWorkspace(run: (root: string) => Promise<void>): Promise<void> {
  const previous = { db: process.env.DATABASE_PATH, claude: process.env.CLAUDE_CONFIG_DIR };
  const root = await mkdtemp(path.join(os.tmpdir(), 'transcript-vault-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(root, 'auth.db');
  process.env.CLAUDE_CONFIG_DIR = path.join(root, 'account-a');
  await initializeDatabase();
  try {
    await run(root);
  } finally {
    closeConnection();
    for (const [key, value] of [['DATABASE_PATH', previous.db], ['CLAUDE_CONFIG_DIR', previous.claude]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  }
}

const PROJECT = '/srv/app';
const TRANSCRIPT = '{"type":"user","uuid":"u1","message":{"role":"user","content":"hello"}}\n{"type":"assistant","uuid":"a1"}\n';

/** A Claude session whose transcript sits where Claude Code writes it, already copied into the vault. */
async function seedSession(root: string, projectPath = PROJECT): Promise<string> {
  const file = path.join(root, 'account-a', 'projects', projectPath.replace(/[^a-zA-Z0-9]/g, '-'), 'native-1.jsonl');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, TRANSCRIPT);
  sessionsDb.createSession('native-1', 'claude', projectPath, 'Chat', undefined, undefined, file);
  assert.deepEqual(await sweepTranscripts(), { captured: 1 });
  return file;
}

test('a transcript deleted from disk is put back from the database where Claude looks for it', async () => {
  await withWorkspace(async (root) => {
    const file = await seedSession(root);
    assert.deepEqual(await sweepTranscripts(), { captured: 0 }, 'unchanged files are not copied again');

    await rm(file);
    assert.equal(await ensureSessionTranscripts('native-1'), true);
    assert.equal(await readFile(file, 'utf8'), TRANSCRIPT);
    assert.equal(sessionsDb.getSessionById('native-1')?.jsonl_path, file);
  });
});

test('a new account home without the provider files gets the session back from the database', async () => {
  await withWorkspace(async (root) => {
    await seedSession(root);
    // Signing in elsewhere: the provider now writes under another home that
    // has none of the old files.
    process.env.CLAUDE_CONFIG_DIR = path.join(root, 'account-b');
    await rm(path.join(root, 'account-a'), { recursive: true, force: true });

    assert.equal(await ensureSessionTranscripts('native-1'), true);
    const newFile = path.join(root, 'account-b', 'projects', '-srv-app', 'native-1.jsonl');
    assert.equal(await readFile(newFile, 'utf8'), TRANSCRIPT);
    assert.equal(sessionsDb.getSessionById('native-1')?.jsonl_path, newFile);
  });
});

test('a transcript that exists is used where it is, even outside the provider home', async () => {
  await withWorkspace(async (root) => {
    const elsewhere = path.join(root, 'elsewhere', 'native-2.jsonl');
    await mkdir(path.dirname(elsewhere), { recursive: true });
    await writeFile(elsewhere, TRANSCRIPT);
    sessionsDb.createSession('native-2', 'claude', PROJECT, 'Chat', undefined, undefined, elsewhere);
    await sweepTranscripts();

    assert.equal(await ensureSessionTranscripts('native-2'), false);
    assert.equal(sessionsDb.getSessionById('native-2')?.jsonl_path, elsewhere);
    assert.ok(!existsSync(path.join(root, 'account-a', 'projects')), 'nothing written into the provider home');
  });
});

test('on another server under another path, the transcript lands under the new project folder', async () => {
  await withWorkspace(async (root) => {
    const file = await seedSession(root);
    await rm(path.join(root, 'account-a'), { recursive: true, force: true }); // a fresh server: no provider files at all
    getConnection().prepare('UPDATE sessions SET project_path = ? WHERE session_id = ?').run('/home/new/app', 'native-1');

    assert.equal(await ensureSessionTranscripts('native-1'), true);
    const moved = path.join(root, 'account-a', 'projects', '-home-new-app', 'native-1.jsonl');
    assert.equal(await readFile(moved, 'utf8'), TRANSCRIPT);
    assert.ok(!existsSync(file));
  });
});

test('a live transcript is never overwritten by an older copy, and newer content is copied on the next sweep', async () => {
  await withWorkspace(async (root) => {
    const file = await seedSession(root);
    const newer = `${TRANSCRIPT}{"type":"user","uuid":"u2"}\n`;
    await writeFile(file, newer);
    const later = new Date(Date.now() + 5000);
    await utimes(file, later, later);

    assert.equal(await ensureSessionTranscripts('native-1'), false);
    assert.equal(await readFile(file, 'utf8'), newer);
    assert.deepEqual(await sweepTranscripts(), { captured: 1 });
    assert.equal(providerTranscriptsDb.getStamp('claude', 'native-1')?.byte_size, Buffer.byteLength(newer));
  });
});

test('deleting a session in Workspace deletes its copy', async () => {
  await withWorkspace(async (root) => {
    await seedSession(root);
    sessionsDb.deleteSessionById('native-1');
    assert.equal(providerTranscriptsDb.getStamp('claude', 'native-1'), null);
  });
});
