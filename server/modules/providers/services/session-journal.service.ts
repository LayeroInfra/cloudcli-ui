import { sessionTurnsDb, type SessionTurnRecord } from '@/modules/database/index.js';
import { createNormalizedMessage } from '@/shared/utils.js';
import type { LLMProvider, NormalizedMessage } from '@/shared/types.js';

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

/**
 * Rebuilds a conversation from the Workspace journal alone (phase 1.4b): each
 * journaled turn as a user message with its author, followed by the agent's
 * journaled reply texts. Used by the providers module's history read when the
 * provider has no transcript for the session any more (or never had one).
 *
 * Tool calls, thinking and anything the journal does not keep are absent;
 * the rows carry no transcript anchors, so edit and fork are not offered on
 * them. Every row is marked `fromJournal`.
 */
export function readJournalHistory(
  sessionId: string,
  provider: LLMProvider,
  options: { until?: string } = {},
): NormalizedMessage[] {
  // `until`: only turns started up to then — the part of the conversation
  // whose transcript was lost, ahead of a newer transcript.
  // The loss time is stored to the second (SQLite CURRENT_TIMESTAMP), turn
  // times to the millisecond: the whole second of the loss still counts.
  const untilMs = options.until ? Date.parse(options.until) + 999 : Number.POSITIVE_INFINITY;
  const turns = sessionTurnsDb.listForSession(sessionId).filter((turn) => Date.parse(turn.created_at) <= untilMs);
  if (turns.length === 0) {
    return [];
  }
  const repliesByTurn = new Map<number, Array<{ reply_id: number; content: string; created_at: string }>>();
  for (const reply of sessionTurnsDb.listRepliesForSession(sessionId)) {
    const list = repliesByTurn.get(reply.turn_id) ?? [];
    list.push(reply);
    repliesByTurn.set(reply.turn_id, list);
  }

  const messages: NormalizedMessage[] = [];
  for (const turn of turns) {
    messages.push(createNormalizedMessage({
      id: `journal_turn_${turn.turn_id}`,
      sessionId,
      timestamp: turn.created_at,
      provider,
      kind: 'text',
      role: 'user',
      content: turn.content,
      author: { userId: turn.user_id, username: turn.username, source: turn.source },
      fromJournal: true,
    }));
    for (const reply of repliesByTurn.get(turn.turn_id) ?? []) {
      messages.push(createNormalizedMessage({
        id: `journal_reply_${reply.reply_id}`,
        sessionId,
        timestamp: reply.created_at,
        provider,
        kind: 'text',
        role: 'assistant',
        content: reply.content,
        fromJournal: true,
      }));
    }
  }
  return messages;
}
