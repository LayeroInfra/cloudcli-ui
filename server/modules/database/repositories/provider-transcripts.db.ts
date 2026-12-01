import { getConnection } from '@/modules/database/connection.js';

/** A vaulted transcript without its content (the cheap check before a capture). */
export type ProviderTranscriptStamp = {
  byte_size: number;
  sha256: string;
  source_mtime_ms: number;
  relative_path: string;
};

/** A vaulted transcript with its gzip content, for putting the file back. */
export type ProviderTranscriptRecord = ProviderTranscriptStamp & {
  provider: string;
  provider_session_id: string;
  session_id: string | null;
  content: Buffer;
  captured_at: string;
};

/**
 * Phase 1.6 transcript vault. Used by the workspace-vault module, which
 * captures transcripts into it and restores them from it.
 */
export const providerTranscriptsDb = {
  getStamp(provider: string, providerSessionId: string): ProviderTranscriptStamp | null {
    const row = getConnection().prepare(`
      SELECT byte_size, sha256, source_mtime_ms, relative_path FROM provider_transcripts
      WHERE provider = ? AND provider_session_id = ?
    `).get(provider, providerSessionId) as ProviderTranscriptStamp | undefined;
    return row ?? null;
  },

  get(provider: string, providerSessionId: string): ProviderTranscriptRecord | null {
    const row = getConnection().prepare(`
      SELECT provider, provider_session_id, session_id, relative_path, content, byte_size, sha256, source_mtime_ms, captured_at
      FROM provider_transcripts WHERE provider = ? AND provider_session_id = ?
    `).get(provider, providerSessionId) as ProviderTranscriptRecord | undefined;
    return row ?? null;
  },

  upsert(input: Omit<ProviderTranscriptRecord, 'captured_at'>): void {
    getConnection().prepare(`
      INSERT INTO provider_transcripts
        (provider, provider_session_id, session_id, relative_path, content, byte_size, sha256, source_mtime_ms, captured_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(provider, provider_session_id) DO UPDATE SET
        session_id = COALESCE(excluded.session_id, provider_transcripts.session_id),
        relative_path = excluded.relative_path,
        content = excluded.content,
        byte_size = excluded.byte_size,
        sha256 = excluded.sha256,
        source_mtime_ms = excluded.source_mtime_ms,
        captured_at = excluded.captured_at
    `).run(
      input.provider, input.provider_session_id, input.session_id, input.relative_path, input.content,
      input.byte_size, input.sha256, input.source_mtime_ms, new Date().toISOString(),
    );
  },

  /** Only the stamp moves: the file was touched but its content is the same. */
  touch(provider: string, providerSessionId: string, sourceMtimeMs: number): void {
    getConnection().prepare(
      'UPDATE provider_transcripts SET source_mtime_ms = ? WHERE provider = ? AND provider_session_id = ?',
    ).run(sourceMtimeMs, provider, providerSessionId);
  },
};
