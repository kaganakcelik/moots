import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SLOW_DOWN } from '../../src/app/copy.js';
import { cancelRequest, createRequest } from '../../src/app/requests.js';
import { createTestApp, HOUR, MINUTE, START, type TestApp } from '../helpers.js';

const PHONE = '+15125550100';

describe('per-person text limit', () => {
  let app: TestApp;
  let turns: number;

  beforeEach(async () => {
    app = await createTestApp();
    turns = 0;
    app.agent.script = () => {
      turns++;
      return Promise.resolve({ messages: ['ok'], followUpLevel: 0 });
    };
  });
  afterEach(() => app.close());

  const textTimes = async (n: number) => {
    for (let i = 0; i < n; i++) await app.text(PHONE, `text ${i}`);
  };

  it('answers 30 texts an hour, says slow down once, then goes quiet', async () => {
    await textTimes(30);
    expect(turns).toBe(30);

    await textTimes(3);
    expect(turns).toBe(30);
    expect(app.messaging.textsTo(PHONE).filter((t) => t === SLOW_DOWN)).toHaveLength(1);
    expect(app.messaging.textsTo(PHONE).at(-1)).toBe(SLOW_DOWN);
  });

  it('picks back up once the hour has passed', async () => {
    await textTimes(31);
    app.clock.advance(HOUR + MINUTE);
    await app.text(PHONE, 'hey again');
    expect(turns).toBe(31);
  });

  it('still opts someone out past the limit', async () => {
    await textTimes(32);
    await app.text(PHONE, 'STOP');
    expect((await app.deps.store.users.findByPhone(PHONE))!.optedOutAt).not.toBeNull();
    expect(app.messaging.textsTo(PHONE).at(-1)).toContain("won't hear from me again");
  });

  it('caps a day at 100 texts even when no single hour is over', async () => {
    for (let hour = 0; hour < 4; hour++) {
      await textTimes(25);
      app.clock.advance(HOUR + MINUTE);
    }
    expect(turns).toBe(100);

    await textTimes(2);
    expect(turns).toBe(100);
    expect(app.messaging.textsTo(PHONE).filter((t) => t === SLOW_DOWN)).toHaveLength(1);
  });
});

describe('per-person request limit', () => {
  let app: TestApp;
  beforeEach(async () => (app = await createTestApp()));
  afterEach(() => app.close());

  it('takes 5 requests a day, counting cancelled ones, then refuses', async () => {
    const kagan = await app.onboardedUser('Kagan', ['basketball']);
    const file = (hoursAhead: number) =>
      createRequest(app.deps, kagan, {
        activity: 'basketball',
        spots: 1,
        startsAt: new Date(START.getTime() + hoursAhead * HOUR),
        location: 'greg',
      });

    for (let i = 1; i <= 5; i++) {
      const result = await file(i);
      if (!result.ok) throw new Error(result.reason);
      await cancelRequest(app.deps, kagan, result.requestId);
    }
    expect(await file(6)).toEqual({ ok: false, reason: 'too_many_requests' });

    app.clock.advance(24 * HOUR + MINUTE);
    expect((await file(30)).ok).toBe(true);
  });
});
