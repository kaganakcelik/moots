import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildState } from '../../src/app/agentContext.js';
import { confirmVerification, setGender, setName, submitEmail } from '../../src/app/onboarding.js';
import { createRequest } from '../../src/app/requests.js';
import { createToolExecutor } from '../../src/app/tools.js';
import type { User } from '../../src/domain/types.js';
import { createTestApp, HOUR, MINUTE, START, type TestApp } from '../helpers.js';

const PHONE = '+15125550100';
const ASK = 'need 2 for hoops tonight at 7 at greg';

describe('a request made before signing up', () => {
  let app: TestApp;
  let user: User;
  const reload = async () => (user = (await app.deps.store.users.findById(user.id))!);
  const tool = (name: string, input: unknown) => createToolExecutor(app.deps, user.id)(name, input);
  const fromSignup = async () =>
    ((await buildState(app.deps, await reload())).profile as Record<string, unknown>)
      .request_from_signup;

  /** Takes the user from a bare record to the interests question. */
  const upToInterests = async () => {
    await setName(app.deps, await reload(), 'jordan');
    await setGender(app.deps, await reload(), { gender: 'male', preference: 'any' });
    await submitEmail(app.deps, await reload(), 'jordan@utexas.edu');
    await confirmVerification(app.deps, app.email.lastTokenFor('jordan@utexas.edu')!);
    await reload();
  };

  beforeEach(async () => {
    app = await createTestApp();
    user = (await app.deps.store.users.findOrCreateByPhone(PHONE, app.clock.now())).user;
  });
  afterEach(() => app.close());

  it('is kept and shown to the AI until signup finishes', async () => {
    expect(await fromSignup()).toBeNull();
    expect(await tool('save_request_for_later', { request: ASK })).toEqual({
      ok: true,
      saved: true,
    });
    expect(await fromSignup()).toBe(ASK);
  });

  it('keeps only the latest ask, and forgets it on an empty one', async () => {
    await tool('save_request_for_later', { request: ASK });
    await tool('save_request_for_later', { request: 'actually just 1' });
    expect(await fromSignup()).toBe('actually just 1');

    expect(await tool('save_request_for_later', { request: '' })).toEqual({
      ok: true,
      saved: false,
    });
    expect(await fromSignup()).toBeNull();
  });

  it('is dropped after a day, since the plan has passed', async () => {
    await tool('save_request_for_later', { request: ASK });
    app.clock.advance(24 * HOUR + MINUTE);
    expect(await fromSignup()).toBeNull();
  });

  it('is refused once the person is signed up; they can just ask', async () => {
    user = await app.onboardedUser('Sam', ['basketball']);
    expect(await tool('save_request_for_later', { request: ASK })).toEqual({
      ok: false,
      reason: 'already_signed_up',
    });
  });

  it('replaces the usage example at the end of signup', async () => {
    await tool('save_request_for_later', { request: ASK });
    await upToInterests();
    const result = (await tool('set_interests', {
      categories: ['sports'],
      other: [],
    })) as Record<string, unknown>;
    expect(result).toMatchObject({ ok: true, request_from_signup: ASK });
    expect(result.usage_example).toBeUndefined();
  });

  it('ends signup with the usage example when nothing was asked', async () => {
    await upToInterests();
    const result = (await tool('set_interests', {
      categories: ['sports'],
      other: [],
    })) as Record<string, unknown>;
    expect(result.usage_example).toBeDefined();
    expect(result.request_from_signup).toBeUndefined();
  });

  it('is cleared once the request is actually made', async () => {
    await tool('save_request_for_later', { request: ASK });
    await upToInterests();
    await tool('set_interests', { categories: ['sports'], other: [] });
    const result = await createRequest(app.deps, await reload(), {
      activity: 'basketball',
      spots: 2,
      startsAt: new Date(START.getTime() + 4 * HOUR),
      location: 'greg',
    });
    expect(result.ok).toBe(true);
    expect(await fromSignup()).toBeNull();
  });
});
