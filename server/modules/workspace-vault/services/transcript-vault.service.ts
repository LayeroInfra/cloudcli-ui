import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';

import { providerTranscriptsDb, sessionsDb } from '@/modules/database/index.js';

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

/** Providers whose transcript is one file the vault can copy and put back. */
const VAULTED_PROVIDERS = new Set(['claude', 'codex']);

/**
 * Where a provider keeps its files for the account the server runs as now.
 * Read on every call: switching account or home is exactly the case the
 * vault exists for.
 */
function providerHome(provider: string): string {
  if (provider === 'codex') {
    return process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex');
  }
  return process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(os.homedir(), '.claude');
}

/** Claude Code names a project's transcript folder after its directory, every non-alphanumeric turned into '-'. */
function claudeProjectFolder(projectPath: string): string {
  return projectPath.replace(/[^a-zA-Z0-9]/g, '-');
}

/**
 * Where the provider looks for this transcript now. Claude finds a session
 * under the folder of the directory it runs in, so the place follows the
 * project's current path (another server, another root) rather than the one
 * it was captured at. Codex finds a thread by id under its sessions folder,
 * so its file goes back where it was relative to the provider home.
 */
function expectedPath(provider: string, providerSessionId: string, projectPath: string | null, relativePath: string): string {
  const home = providerHome(provider);
  if (provider === 'claude' && projectPath) {
    return path.join(home, 'projects', claudeProjectFolder(projectPath), `${providerSessionId}.jsonl`);
  }
  return path.join(home, relativePath);
}

function relativeToHome(provider: string, providerSessionId: string, projectPath: string | null, filePath: string): string {
  const relative = path.relative(providerHome(provider), filePath);
  if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
    return relative;
  }
  // Captured from outside the current home (an older account's folder):
  // keep the provider's own layout.
  return provider === 'claude' && projectPath
    ? path.join('projects', claudeProjectFolder(projectPath), `${providerSessionId}.jsonl`)
    : path.join('sessions', path.basename(filePath));
}

type TranscriptLocation = {
  session_id: string;
  provider: string;
  provider_session_id: string;
  project_path: string | null;
  jsonl_path: string;
};

/**
 * Copies one transcript into the vault when it changed since the last copy.
 * Returns true when the vault was written.
 */
async function capture(location: TranscriptLocation): Promise<boolean> {
  let stats;
  try {
    stats = await stat(location.jsonl_path);
  } catch {
    return false;
  }
  if (!stats.isFile()) {
    return false;
  }
  const mtimeMs = Math.trunc(stats.mtimeMs);
  const stamp = providerTranscriptsDb.getStamp(location.provider, location.provider_session_id);
  if (stamp && stamp.source_mtime_ms === mtimeMs && stamp.byte_size === stats.size) {
    return false;
  }

  const raw = await readFile(location.jsonl_path);
  const sha256 = createHash('sha256').update(raw).digest('hex');
  if (stamp && stamp.sha256 === sha256) {
    providerTranscriptsDb.touch(location.provider, location.provider_session_id, mtimeMs);
    return false;
  }
  providerTranscriptsDb.upsert({
    provider: location.provider,
    provider_session_id: location.provider_session_id,
    session_id: location.session_id,
    relative_path: relativeToHome(location.provider, location.provider_session_id, location.project_path, location.jsonl_path),
    content: await gzipAsync(raw),
    byte_size: raw.length,
    sha256,
    source_mtime_ms: mtimeMs,
  });
  return true;
}

let sweepInFlight: Promise<{ captured: number }> | null = null;

/**
 * Copies every changed transcript into the vault. Cheap when nothing
 * changed: one stat per file. Concurrent callers share one pass.
 */
export function sweepTranscripts(): Promise<{ captured: number }> {
  if (!sweepInFlight) {
    sweepInFlight = (async () => {
      let captured = 0;
      for (const location of sessionsDb.listTranscriptLocations()) {
        try {
          if (await capture(location)) captured += 1;
        } catch (error) {
          console.warn(`[vault] Could not copy ${location.jsonl_path}:`, (error as Error).message);
        }
      }
      return { captured };
    })().finally(() => {
      sweepInFlight = null;
    });
  }
  return sweepInFlight;
}

function isInside(filePath: string, directory: string): boolean {
  const relative = path.relative(directory, filePath);
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/**
 * Puts one transcript where the provider looks for it now, when it is not
 * there. Returns where it is, or null when neither the file nor a copy exists.
 *
 * A file that exists under the current provider home is always used as it
 * is: it is the live transcript, newer than any copy, and nothing is written
 * over or beside it. A file under another home (another account's folder) is
 * brought into the current one. Only a missing file is restored from the
 * vault.
 */
async function restore(
  sessionId: string,
  provider: string,
  providerSessionId: string,
  projectPath: string | null,
  knownPath: string | null,
): Promise<{ path: string; restored: boolean } | null> {
  const home = providerHome(provider);
  const liveFile = knownPath && existsSync(knownPath) ? knownPath : null;
  if (liveFile && isInside(liveFile, home)) {
    return { path: liveFile, restored: false };
  }

  const record = liveFile ? null : providerTranscriptsDb.get(provider, providerSessionId);
  if (!liveFile && !record) {
    return null;
  }
  const relativePath = record?.relative_path
    ?? relativeToHome(provider, providerSessionId, projectPath, liveFile as string);
  const target = expectedPath(provider, providerSessionId, projectPath, relativePath);

  if (!existsSync(target)) {
    await mkdir(path.dirname(target), { recursive: true });
    const content = liveFile ? await readFile(liveFile) : await gunzipAsync((record as { content: Buffer }).content);
    const temporary = `${target}.${process.pid}.${Date.now()}.restore`;
    await writeFile(temporary, content, { mode: 0o600 });
    await rename(temporary, target);
  }
  if (knownPath !== target) {
    sessionsDb.setTranscriptPath(sessionId, providerSessionId, provider, target);
  }
  return { path: target, restored: true };
}

/**
 * Makes sure every transcript a session needs is on disk where its provider
 * looks for it — the current one and the parts its context was cleared off —
 * restoring from the vault what is missing (phase 1.6). Used by the websocket
 * module before a run and by the providers module before reading a history
 * or dropping a session whose file vanished. Returns true when something was
 * put back.
 */
export async function ensureSessionTranscripts(sessionId: string): Promise<boolean> {
  const session = sessionsDb.getSessionById(sessionId);
  if (!session || !VAULTED_PROVIDERS.has(session.provider)) {
    return false;
  }
  let restoredAny = false;
  if (session.provider_session_id) {
    const result = await restore(sessionId, session.provider, session.provider_session_id, session.project_path, session.jsonl_path);
    restoredAny ||= Boolean(result?.restored);
  }
  for (const segment of sessionsDb.getClearedContextSegments(sessionId)) {
    const result = await restore(sessionId, session.provider, segment.providerSessionId, session.project_path, segment.jsonlPath);
    restoredAny ||= Boolean(result?.restored);
  }
  return restoredAny;
}

/** Whether the vault holds this session's current transcript. */
export function hasVaultedTranscript(provider: string, providerSessionId: string): boolean {
  return providerTranscriptsDb.getStamp(provider, providerSessionId) !== null;
}
