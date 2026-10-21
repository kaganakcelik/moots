/**
 * Turns a message from Photon's live stream into the `InboundPayload` the
 * rest of the server handles.
 *
 * The stream carries much more than texts: read receipts (in bursts),
 * typing signals, group membership changes, our own sends echoed back. Only
 * what a person wrote to moots becomes a payload; everything else is dropped
 * here so it can never trigger a reply. See docs/photon.md.
 */
import type { InboundPayload } from '../../app/jobs.js';

/** The fields of a Spectrum iMessage space this module reads. */
export interface PhotonSpace {
  id: string;
  type?: 'dm' | 'group';
  /** The line the conversation is on: an E.164 number, or "shared" on the free and Pro plans. */
  phone?: string;
}

/** The fields of a Spectrum message this module reads. */
export interface PhotonMessage {
  id: string;
  direction: 'inbound' | 'outbound';
  sender?: { id: string };
  content: PhotonContent;
  /** Marks the conversation read up to this message, so the sender sees "Read". */
  read?: () => Promise<void>;
}

type PhotonContent =
  | { type: 'text'; text: string }
  | {
      type: 'poll_option';
      option: { title: string };
      selected: boolean;
      pollMessageGuid: string;
    }
  | {
      type: 'reaction';
      emoji: string;
      target?: { id?: string; content?: { type: string; text?: string } };
    }
  | { type: string };

/** How much of the reacted-to message the AI is shown. */
const REACTION_PREVIEW_CHARS = 80;

/** The line a conversation is on, or null when it is the shared pool (nothing to pin to). */
export function lineOf(space: PhotonSpace): string | null {
  return space.phone && space.phone !== 'shared' ? space.phone : null;
}

/**
 * Maps one stream message to an inbound payload, or null when it is not
 * something a person said to moots.
 */
export function parsePhotonInbound(
  space: PhotonSpace,
  message: PhotonMessage,
): InboundPayload | null {
  if (message.direction !== 'inbound' || !message.sender?.id) return null;

  const text = textOf(message.content);
  if (text === null) return null;

  return {
    phone: message.sender.id,
    text,
    isGroup: space.type === 'group',
    eventId: message.id,
    line: lineOf(space),
    reaction: reactionOf(message.content),
    pollVote: pollVoteOf(message.content),
  };
}

/** For a tap on a poll: which poll, which option, and whether it is now selected. */
function pollVoteOf(content: PhotonContent): InboundPayload['pollVote'] {
  if (content.type !== 'poll_option' || !('pollMessageGuid' in content)) return null;
  return {
    pollId: content.pollMessageGuid,
    option: content.option.title,
    selected: content.selected,
  };
}

/** For a tapback, which message it was on, so code can tell whether it answers an invite. */
function reactionOf(content: PhotonContent): InboundPayload['reaction'] {
  if (content.type !== 'reaction' || !('emoji' in content)) return null;
  const target = content.target;
  const text = target?.content?.type === 'text' ? (target.content.text ?? null) : null;
  return { targetId: target?.id ?? null, targetText: text };
}

function textOf(content: PhotonContent): string | null {
  if (content.type === 'text' && 'text' in content) {
    return content.text.trim() === '' ? null : content.text;
  }
  if (content.type === 'reaction' && 'emoji' in content) {
    // A tapback on an invite is a real answer ("👍" means yes), so the AI
    // sees it as a short line naming what was reacted to.
    const target = content.target?.content;
    const preview =
      target?.type === 'text' && target.text ? target.text.slice(0, REACTION_PREVIEW_CHARS) : null;
    return preview ? `(reacted ${content.emoji} to "${preview}")` : `(reacted ${content.emoji})`;
  }
  if (content.type === 'poll_option' && 'pollMessageGuid' in content) {
    // Kept in the history so the AI and the dashboard can see what they tapped.
    return `(${content.selected ? 'tapped' : 'untapped'} "${content.option.title}" in the poll)`;
  }
  // Read receipts, typing, attachments, membership and rename events.
  return null;
}

/**
 * Shows the sender "Read" under a text moots has received. Only for one-to-one
 * texts: moots does not read group chats, so it does not mark them read.
 * Best effort: the text is already saved, so a failure here changes nothing.
 */
export async function markRead(space: PhotonSpace, message: PhotonMessage): Promise<void> {
  if (space.type === 'group' || message.direction !== 'inbound' || !message.read) return;
  await message.read();
}
