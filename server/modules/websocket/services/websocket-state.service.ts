import type { RealtimeClientConnection } from '@/shared/types.js';

/**
 * Numeric readyState for an open WebSocket connection.
 *
 * We keep this in module state so services that broadcast updates do not need
 * to import `ws` directly just to compare open/closed state.
 */
export const WS_OPEN_STATE = 1;

/**
 * Shared registry of active chat WebSocket connections.
 *
 * Project/session services publish realtime updates by iterating this set.
 */
export const connectedClients = new Set<RealtimeClientConnection>();

/**
 * The signed-in user of each chat connection, recorded when it opens, so a
 * broadcast can skip connections whose user may not see what it is about.
 */
const connectionUserIds = new WeakMap<RealtimeClientConnection, number>();

/** Called by the chat websocket handler when a connection opens. */
export function setConnectionUserId(client: RealtimeClientConnection, userId: number | null): void {
  if (userId !== null) {
    connectionUserIds.set(client, userId);
  }
}

/**
 * Decides per connection whether a broadcast goes to it, given that
 * connection's user id (null when unknown). Builders of session and project
 * events pass one so a private project's activity reaches only its owner.
 */
export type BroadcastAudience = (userId: number | null) => boolean;

/**
 * Sends one or more already-serialized payloads to every connected chat
 * client, walking `connectedClients` exactly once regardless of how many
 * payloads are given (a batch of session-upsert deltas sends all of them to
 * a client before moving to the next, rather than re-walking the set per
 * payload).
 *
 * The single producer of fan-out broadcasts in this module: the session
 * upsert broadcaster, the `chat.side_question` socket handler and the side-questions
 * dismiss route all used to walk `connectedClients` themselves with the same
 * loop. Consumed through `@/modules/websocket/index.js` by
 * `session-upsert-broadcast.service.ts` and by the providers module's
 * `side-questions.service.ts` (as the default `notify` for `ask`/`dismiss`).
 */
export function broadcastToConnectedClients(
  payload: string | string[],
  audience?: BroadcastAudience | BroadcastAudience[],
): void {
  const payloads = Array.isArray(payload) ? payload : [payload];
  if (payloads.length === 0) {
    return;
  }

  // One audience for all payloads, or one per payload (a batch of sessions
  // from different projects).
  const audienceFor = (index: number): BroadcastAudience | undefined =>
    Array.isArray(audience) ? audience[index] : audience;

  connectedClients.forEach((client) => {
    if (client.readyState === WS_OPEN_STATE) {
      const userId = connectionUserIds.get(client) ?? null;
      payloads.forEach((item, index) => {
        const isAudience = audienceFor(index);
        if (!isAudience || isAudience(userId)) {
          client.send(item);
        }
      });
    }
  });
}
