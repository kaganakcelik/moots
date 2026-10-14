/**
 * Where every inbound text enters the system.
 *
 * Inbox first: the raw event is stored before anything acts on it, and the
 * conversation is handled later by the `inbound` job. A crash after this
 * point cannot lose the text, and a repeat delivery of the same event (the
 * provider replaying after a reconnect, say) is dropped here.
 */
import type { Deps } from './deps.js';
import { conversationLock, type InboundPayload, JOB_KINDS } from './jobs.js';

/**
 * Saves one inbound event and queues its handling.
 * @param raw The provider's event as received, kept for debugging.
 * @returns True if the event was new, false if it was a duplicate.
 */
export async function receiveInbound(
  deps: Deps,
  event: InboundPayload,
  raw: unknown,
): Promise<boolean> {
  const now = deps.clock.now();
  const isNew = await deps.store.inbox.insertIfNew(event.eventId, raw, now);
  if (isNew) {
    await deps.store.jobs.enqueue({
      kind: JOB_KINDS.inbound,
      payload: event,
      runAt: now,
      lockKey: conversationLock(event.phone),
    });
  }
  return isNew;
}
