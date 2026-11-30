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

/** One journaled assistant reply text, oldest first. */
export type SessionTurnReplyRecord = {
  reply_id: number;
  turn_id: number;
  content: string;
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

  /** Journals one final assistant reply text of a turn (1.4b). Written by the websocket run registry. */
  recordReply(turnId: number, content: string): void {
    getConnection().prepare(
      'INSERT INTO session_turn_replies (turn_id, content, created_at) VALUES (?, ?, ?)',
    ).run(turnId, content, new Date().toISOString());
  },

  /** A session's journaled replies, oldest first, for rebuilding its history without a transcript. */
  listRepliesForSession(sessionId: string): SessionTurnReplyRecord[] {
    return getConnection().prepare(`
      SELECT session_turn_replies.reply_id, session_turn_replies.turn_id, session_turn_replies.content, session_turn_replies.created_at
      FROM session_turn_replies
      JOIN session_turns ON session_turns.turn_id = session_turn_replies.turn_id
      WHERE session_turns.session_id = ?
      ORDER BY session_turn_replies.reply_id
    `).all(sessionId) as SessionTurnReplyRecord[];
  },

  /** Whether Workspace holds any of this session's conversation (used before dropping its row). */
  hasTurns(sessionId: string): boolean {
    return Boolean(getConnection().prepare('SELECT 1 FROM session_turns WHERE session_id = ? LIMIT 1').get(sessionId));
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
