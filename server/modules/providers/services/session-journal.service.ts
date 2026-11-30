import { sessionTurnsDb, type SessionTurnRecord } from '@/modules/database/index.js';
import type { NormalizedMessage } from '@/shared/types.js';

// A provider writes the user row a moment after the turn starts; a turn is
// only a candidate for messages written within this window after it.
const MATCH_WINDOW_MS = 10 * 60 * 1000;
// Clock skew between journaling and the provider's timestamp.
const EARLY_TOLERANCE_MS = 5 * 1000;

function normalizeText(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/**
 * The provider may decorate what was sent (attachment notes, command
 * wrappers) or the composer may add to it, so either side containing the
 * other counts — but never an empty one.
 */
function sameTurnText(messageText: string, turnText: string): boolean {
  if (!messageText || !turnText) {
    return false;
  }
  return messageText === turnText || messageText.includes(turnText) || turnText.includes(messageText);
}

/**
 * Sets `author` on the user messages of a history page from the Workspace
 * turn journal (phase 1.4). Used by the providers module's history read.
 *
 * Matching is by text and time, because a provider transcript does not carry
 * anything Workspace wrote: each user message takes the latest unused turn
 * with the same text that started shortly before it. Messages with no such
 * turn (CLI runs, history from before the journal) stay unattributed —
 * attribution never guesses.
 */
export function attributeUserMessages(
  sessionId: string,
  messages: NormalizedMessage[],
  turns: SessionTurnRecord[] = sessionTurnsDb.listForSession(sessionId),
): NormalizedMessage[] {
  if (turns.length === 0) {
    return messages;
  }

  const candidates = turns.map((turn) => ({
    turn,
    text: normalizeText(turn.content),
    at: Date.parse(turn.created_at),
    used: false,
  }));

  return messages.map((message) => {
    if (message.role !== 'user' || message.kind !== 'text' || typeof message.content !== 'string') {
      return message;
    }
    const messageAt = Date.parse(message.timestamp);
    const messageText = normalizeText(message.content);
    if (!Number.isFinite(messageAt) || !messageText) {
      return message;
    }

    let best: (typeof candidates)[number] | null = null;
    for (const candidate of candidates) {
      if (candidate.used || !Number.isFinite(candidate.at)) continue;
      const lead = messageAt - candidate.at;
      if (lead < -EARLY_TOLERANCE_MS || lead > MATCH_WINDOW_MS) continue;
      if (!sameTurnText(messageText, candidate.text)) continue;
      if (!best || candidate.at > best.at) best = candidate;
    }
    if (!best) {
      return message;
    }

    best.used = true;
    return {
      ...message,
      author: { userId: best.turn.user_id, username: best.turn.username, source: best.turn.source },
    };
  });
}
