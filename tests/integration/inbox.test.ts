import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { receiveInbound } from '../../src/app/inbox.js';
import type { InboundPayload } from '../../src/app/jobs.js';
import { createTestApp, type TestApp } from '../helpers.js';

const PHONE = '+15125550100';
const LINE = '+15125559999';

const inbound = (eventId: string, text: string, line: string | null = LINE): InboundPayload => ({
  phone: PHONE,
  text,
  isGroup: false,
  eventId,
  line,
});

describe('inbox', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await createTestApp();
    app.agent.script = () => Promise.resolve({ messages: ['hey'], followUpLevel: 0 });
  });
  afterEach(() => app.close());

  it('saves a text and replies to it from the line it arrived on', async () => {
    expect(await receiveInbound(app.deps, inbound('evt-1', 'hello moots'), {})).toBe(true);
    await app.worker.runUntilIdle();

    expect(app.messaging.textsTo(PHONE)).toEqual(['hey']);
    expect(app.messaging.texts[0]!.line).toBe(LINE);
    expect((await app.deps.store.users.findByPhone(PHONE))?.linePhone).toBe(LINE);
  });

  it('drops a second delivery of the same event', async () => {
    await receiveInbound(app.deps, inbound('evt-1', 'hello'), {});
    expect(await receiveInbound(app.deps, inbound('evt-1', 'hello'), {})).toBe(false);
    await app.worker.runUntilIdle();

    expect(app.messaging.textsTo(PHONE)).toEqual(['hey']);
  });

  it('follows a person to a new line, and keeps the old one when none is given', async () => {
    await receiveInbound(app.deps, inbound('evt-1', 'hi', LINE), {});
    await receiveInbound(app.deps, inbound('evt-2', 'hi again', '+15125558888'), {});
    await receiveInbound(app.deps, inbound('evt-3', 'still here', null), {});
    await app.worker.runUntilIdle();

    expect((await app.deps.store.users.findByPhone(PHONE))?.linePhone).toBe('+15125558888');
  });
});
