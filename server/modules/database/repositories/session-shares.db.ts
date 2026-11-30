import { getConnection } from '@/modules/database/connection.js';

/** One user a session is shared with, as the share dialog lists it. */
type SessionShareRow = {
  user_id: number;
  username: string;
  granted_by_user_id: number | null;
  created_at: string;
};

/**
 * Phase 1.3 session shares. The workspace-access module uses this repository
 * to grant, revoke and check access to single chats; the session listings
 * read the same table through `SESSION_VISIBLE_TO_VIEWER_SQL`.
 */
export const sessionSharesDb = {
  listForSession(sessionId: string): SessionShareRow[] {
    return getConnection().prepare(`
      SELECT session_shares.user_id, users.username, session_shares.granted_by_user_id, session_shares.created_at
      FROM session_shares
      JOIN users ON users.id = session_shares.user_id
      WHERE session_shares.session_id = ?
      ORDER BY users.username
    `).all(sessionId) as SessionShareRow[];
  },

  isSharedWith(sessionId: string, userId: number): boolean {
    return Boolean(getConnection()
      .prepare('SELECT 1 FROM session_shares WHERE session_id = ? AND user_id = ?')
      .get(sessionId, userId));
  },

  /** Idempotent: sharing again keeps the original grant. */
  share(sessionId: string, userId: number, grantedByUserId: number): void {
    getConnection().prepare(`
      INSERT INTO session_shares (session_id, user_id, granted_by_user_id) VALUES (?, ?, ?)
      ON CONFLICT(session_id, user_id) DO NOTHING
    `).run(sessionId, userId, grantedByUserId);
  },

  unshare(sessionId: string, userId: number): void {
    getConnection().prepare('DELETE FROM session_shares WHERE session_id = ? AND user_id = ?').run(sessionId, userId);
  },
};
