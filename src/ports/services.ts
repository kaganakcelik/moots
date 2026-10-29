/**
 * Ports for outside services: messaging, email, the AI agent and the clock.
 *
 * The application layer depends only on these interfaces. Each has a real
 * adapter (Photon, Resend, Anthropic, the system clock) and a fake one, so the
 * whole product runs in tests and in the terminal simulator with no accounts,
 * and a provider can be replaced by writing one new adapter.
 */
import type { FollowUpLevel } from '../domain/types.js';

export interface SentMessage {
  /** The provider's id for the message, if it gives one. */
  providerMessageId: string | null;
}

/**
 * Sends texts. Implemented by Photon in production.
 *
 * `line` is the number of ours to send from, for providers with several (see
 * `User.linePhone`). Null lets the provider choose.
 */
export interface Messaging {
  /** Sends a one-to-one text. `idempotencyKey` makes a retried send safe. */
  sendText(
    to: string,
    body: string,
    idempotencyKey: string,
    line?: string | null,
  ): Promise<SentMessage>;
  /**
   * Sends a native iMessage poll (people tap one or more options) in the
   * one-to-one chat with `to`. Taps come back as inbound poll votes naming
   * the poll by the returned `providerMessageId`.
   */
  sendPoll(
    to: string,
    title: string,
    options: string[],
    idempotencyKey: string,
    line?: string | null,
  ): Promise<SentMessage>;
  /**
   * Starts a group chat containing our number and `to`, with `body` as the
   * opening message. `body` must be plain text: a link in the first message
   * hurts deliverability. Returns the provider's chat id.
   */
  createGroupChat(
    to: string[],
    body: string,
    idempotencyKey: string,
    line?: string | null,
  ): Promise<string>;
  /**
   * Shows or hides the typing indicator ("…") in the one-to-one chat with
   * `to`. Best effort: a provider without it may do nothing.
   */
  setTyping(to: string, typing: boolean, line?: string | null): Promise<void>;
  /**
   * Sets the background of the one-to-one chat with `to` to one of Messages'
   * built-in presets (e.g. "skyHaze"). Cosmetic: callers ignore failures.
   */
  setChatBackground(to: string, preset: string, line?: string | null): Promise<void>;
  /** Adds one person to an existing group chat. */
  addToGroupChat(chatId: string, phone: string, line?: string | null): Promise<void>;
  /** Takes one person out of a group chat, for someone who dropped out of a game. */
  removeFromGroupChat(chatId: string, phone: string, line?: string | null): Promise<void>;
  /**
   * Posts a message in an existing group chat. `members` is everyone in it,
   * for providers that cannot address the group itself and must text each.
   */
  sendToGroupChat(
    chatId: string,
    body: string,
    idempotencyKey: string,
    members: string[],
    line?: string | null,
  ): Promise<void>;
}

/** Sends the verification email. Implemented by Resend in production. */
export interface EmailSender {
  sendVerification(to: string, link: string): Promise<void>;
}

/** The source of "now". Faked in tests so hours pass instantly. */
export interface Clock {
  now(): Date;
}

/** One line of recent conversation shown to the agent. */
export interface TranscriptLine {
  from: 'user' | 'moots';
  body: string;
  at: Date;
}

/** Why the agent is being run. */
export type AgentTrigger =
  /**
   * The user just sent this text. `returning` is set when they had opted out
   * and this text turned moots back on for them.
   */
  | { kind: 'inbound'; text: string; returning?: boolean }
  /** The user has not answered moots' last text; write one short nudge. */
  | { kind: 'nudge' };

export interface AgentTurn {
  now: Date;
  /** Everything the agent may know about this user, as JSON-serializable data. */
  state: Record<string, unknown>;
  transcript: TranscriptLine[];
  trigger: AgentTrigger;
}

export interface AgentReply {
  /** The texts to send, in order. Usually one. Empty means say nothing. */
  messages: string[];
  followUpLevel: FollowUpLevel;
}

/**
 * Runs a tool the agent asked for and returns a JSON-serializable result that
 * the agent reads. Supplied by the application layer, which is where the
 * consequences (database writes, emails, invites) actually happen.
 */
export type ToolExecutor = (name: string, input: unknown) => Promise<unknown>;

/** The AI that reads a text and decides what to say and do. */
export interface Agent {
  runTurn(turn: AgentTurn, executeTool: ToolExecutor): Promise<AgentReply>;
}

/** One piece of user-typed text that other users would see. */
export interface ModerationField {
  /** Which part it is: first_name, activity, location, event or note. */
  field: string;
  value: string;
}

export type ModerationResult =
  | {
      allowed: true;
      /**
       * For an off-list activity: which of the offered typed interests fit it,
       * exactly as offered. Empty otherwise.
       */
      matchingInterests: string[];
    }
  | {
      allowed: false;
      field: string;
      /**
       * inappropriate: sexual, hateful, drugs, dating, or aimed at a person.
       * private_place: someone's home or room rather than a public or shared space.
       * not_an_activity: too vague to invite anyone to ("hang out").
       */
      problem: 'inappropriate' | 'private_place' | 'not_an_activity';
      /** A short reason, for the flag the team sees. Never shown to the user verbatim. */
      reason: string;
    };

/**
 * Layer 2 of keeping what one user types away from other users clean: a
 * separate, narrow AI check on text that will be sent to others. Throws if it
 * cannot give an answer; callers then hold the action rather than let unchecked
 * text through.
 */
export interface Moderator {
  check(input: {
    fields: ModerationField[];
    /** For an off-list activity: interests users have typed, to pick the ones that fit. */
    interestLabels?: string[];
  }): Promise<ModerationResult>;
}

/** Minimal structured logger, satisfied by pino. */
export interface Logger {
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
}
