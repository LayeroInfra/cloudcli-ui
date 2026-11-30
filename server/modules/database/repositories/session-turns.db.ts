import { getConnection } from '@/modules/database/connection.js';

/** One journaled turn with its author's name, oldest first. */
export type SessionTurnRecord = {
  turn_id: number;
  session_id: string;
  user_id: number | null;
  username: string | null;
  source: string;
  content: string;
  attachment_count: number;
  /** ISO-8601 UTC. */
  created_at: string;
};

/**
 * Phase 1.4 turn journal. The websocket module's run registry records every
 * turn a run starts with; the providers module reads it to say who wrote each
 * user message of a history.
 */
export const sessionTurnsDb = {
  record(input: {
    sessionId: string;
    userId: number | null;
    source: string;
    content: string;
    attachmentCount: number;
  }): number {
    const result = getConnection().prepare(`
      INSERT INTO session_turns (session_id, user_id, source, content, attachment_count, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(input.sessionId, input.userId, input.source, input.content, input.attachmentCount, new Date().toISOString());
    return Number(result.lastInsertRowid);
  },

  listForSession(sessionId: string): SessionTurnRecord[] {
    return getConnection().prepare(`
      SELECT session_turns.turn_id, session_turns.session_id, session_turns.user_id, users.username,
             session_turns.source, session_turns.content, session_turns.attachment_count, session_turns.created_at
      FROM session_turns
      LEFT JOIN users ON users.id = session_turns.user_id
      WHERE session_turns.session_id = ?
      ORDER BY session_turns.turn_id
    `).all(sessionId) as SessionTurnRecord[];
  },
};
