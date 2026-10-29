/**
 * In-memory stand-ins for the outside services.
 *
 * Used by tests and by the terminal simulator. They record what the
 * application asked for (texts, group chats, emails) so a test can assert on
 * it, and they let time be moved by hand.
 */
import { randomUUID } from 'node:crypto';
import type {
  Agent,
  AgentReply,
  AgentTurn,
  Clock,
  EmailSender,
  Logger,
  Messaging,
  ModerationResult,
  Moderator,
  SentMessage,
  ToolExecutor,
} from '../../ports/services.js';

export interface RecordedText {
  to: string;
  body: string;
  /** The line it was sent from, when one was given. */
  line: string | null;
}

export interface RecordedGroup {
  id: string;
  /** Everyone in the chat besides us, including people added later. */
  to: string[];
  body: string;
  line: string | null;
}

/** Someone added to an existing group chat. */
export interface RecordedGroupAdd {
  chatId: string;
  added: string;
}

/** A message posted in an existing group chat. */
export interface RecordedGroupMessage {
  chatId: string;
  groupBody: string;
}

export type RecordedSend = RecordedText | RecordedGroup | RecordedGroupAdd | RecordedGroupMessage;

/** Records texts and group chats instead of sending them. */
export class FakeMessaging implements Messaging {
  readonly texts: RecordedText[] = [];
  readonly groups: RecordedGroup[] = [];
  readonly groupMessages: RecordedGroupMessage[] = [];
  /** Polls sent, with the id their votes will name. */
  readonly polls: { to: string; title: string; options: string[]; id: string }[] = [];
  /** Typing indicator changes, in order: who, and whether it was turned on. */
  readonly typing: { to: string; typing: boolean }[] = [];
  readonly backgrounds: { to: string; preset: string }[] = [];
  /** Called for every text, group, add and group message, e.g. to print it in the simulator. */
  onSend: ((event: RecordedSend) => void) | null = null;
  private readonly seenKeys = new Set<string>();

  sendText(
    to: string,
    body: string,
    idempotencyKey: string,
    line: string | null = null,
  ): Promise<SentMessage> {
    // Mirrors the real provider: a repeated key is accepted but not re-sent.
    if (!this.seenKeys.has(idempotencyKey)) {
      this.seenKeys.add(idempotencyKey);
      const text = { to, body, line };
      this.texts.push(text);
      this.onSend?.(text);
    }
    return Promise.resolve({ providerMessageId: randomUUID() });
  }

  sendPoll(
    to: string,
    title: string,
    options: string[],
    idempotencyKey: string,
  ): Promise<SentMessage> {
    const id = randomUUID();
    if (!this.seenKeys.has(idempotencyKey)) {
      this.seenKeys.add(idempotencyKey);
      this.polls.push({ to, title, options, id });
      // The simulator prints sends; a poll shows there as a line of text.
      this.onSend?.({ to, body: `(poll) ${title}: ${options.join(' / ')}`, line: null });
    }
    return Promise.resolve({ providerMessageId: id });
  }

  /** The newest poll sent to `to`. */
  lastPollTo(to: string) {
    return this.polls.filter((p) => p.to === to).at(-1);
  }

  createGroupChat(
    to: string[],
    body: string,
    idempotencyKey: string,
    line: string | null = null,
  ): Promise<string> {
    const existing = this.groups.find((g) => g.id === idempotencyKey);
    if (existing) return Promise.resolve(existing.id);
    const group = { id: idempotencyKey, to, body, line };
    this.groups.push(group);
    this.onSend?.(group);
    return Promise.resolve(group.id);
  }

  setTyping(to: string, typing: boolean): Promise<void> {
    this.typing.push({ to, typing });
    return Promise.resolve();
  }

  setChatBackground(to: string, preset: string): Promise<void> {
    this.backgrounds.push({ to, preset });
    return Promise.resolve();
  }

  addToGroupChat(chatId: string, phone: string): Promise<void> {
    const group = this.groups.find((g) => g.id === chatId);
    if (!group) return Promise.reject(new Error(`no group chat ${chatId}`));
    if (!group.to.includes(phone)) {
      group.to.push(phone);
      this.onSend?.({ chatId, added: phone });
    }
    return Promise.resolve();
  }

  removeFromGroupChat(chatId: string, phone: string): Promise<void> {
    const group = this.groups.find((g) => g.id === chatId);
    if (!group) return Promise.reject(new Error(`no group chat ${chatId}`));
    const at = group.to.indexOf(phone);
    if (at >= 0) group.to.splice(at, 1);
    return Promise.resolve();
  }

  sendToGroupChat(chatId: string, body: string, idempotencyKey: string): Promise<void> {
    if (!this.seenKeys.has(idempotencyKey)) {
      this.seenKeys.add(idempotencyKey);
      const message = { chatId, groupBody: body };
      this.groupMessages.push(message);
      this.onSend?.(message);
    }
    return Promise.resolve();
  }

  /** Messages posted in one group chat after its intro, in order. */
  messagesIn(chatId: string): string[] {
    return this.groupMessages.filter((m) => m.chatId === chatId).map((m) => m.groupBody);
  }

  /** Every text sent to one number, in order. */
  textsTo(phone: string): string[] {
    return this.texts.filter((t) => t.to === phone).map((t) => t.body);
  }

  lastTextTo(phone: string): string | undefined {
    return this.textsTo(phone).at(-1);
  }
}

/** Records verification links instead of emailing them. */
export class FakeEmail implements EmailSender {
  readonly sent: { to: string; link: string }[] = [];
  onSend: ((email: { to: string; link: string }) => void) | null = null;

  sendVerification(to: string, link: string): Promise<void> {
    const email = { to, link };
    this.sent.push(email);
    this.onSend?.(email);
    return Promise.resolve();
  }

  /** The token from the most recent link sent to an address. */
  lastTokenFor(address: string): string | undefined {
    const link = this.sent.findLast((e) => e.to === address)?.link;
    return link?.slice(link.lastIndexOf('/') + 1);
  }
}

/** A clock that only moves when told to. */
export class FakeClock implements Clock {
  constructor(private current: Date) {}

  now(): Date {
    return new Date(this.current);
  }

  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }

  set(date: Date): void {
    this.current = new Date(date);
  }
}

export const systemClock: Clock = { now: () => new Date() };

/**
 * An agent driven by a function instead of a model, so use cases can be
 * tested deterministically. The function plays the AI: it reads the turn, may
 * call tools, and returns the reply.
 */
export class ScriptedAgent implements Agent {
  constructor(public script: (turn: AgentTurn, tool: ToolExecutor) => Promise<AgentReply>) {}

  runTurn(turn: AgentTurn, executeTool: ToolExecutor): Promise<AgentReply> {
    return this.script(turn, executeTool);
  }
}

export const silentLogger: Logger = { info() {}, warn() {}, error() {} };

/**
 * A stand-in for the AI content check. Allows everything unless a test sets
 * `respond`, and records what it was asked so tests can assert on it.
 */
export class FakeModerator implements Moderator {
  readonly checked: Parameters<Moderator['check']>[0][] = [];
  respond: (input: Parameters<Moderator['check']>[0]) => Promise<ModerationResult> = () =>
    Promise.resolve({ allowed: true, matchingInterests: [] });

  check(input: Parameters<Moderator['check']>[0]): Promise<ModerationResult> {
    this.checked.push(input);
    return this.respond(input);
  }
}
