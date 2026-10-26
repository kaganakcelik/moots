import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setGender } from '../../src/app/onboarding.js';
import { createRequest } from '../../src/app/requests.js';
import type { User } from '../../src/domain/types.js';
import { createTestApp, HOUR, MINUTE, START, type TestApp } from '../helpers.js';

const TONIGHT = new Date(START.getTime() + 4 * HOUR);

describe('who is invited, by gender preference', () => {
  let app: TestApp;
  let people: Record<string, User>;

  beforeEach(async () => {
    app = await createTestApp();
    const make = (name: string, gender?: Parameters<TestApp['onboardedUser']>[2]) =>
      app.onboardedUser(name, ['basketball'], gender);
    people = {
      guyAny: await make('Gus', { gender: 'male', preference: 'any' }),
      guyOnly: await make('Gil', { gender: 'male', preference: 'same' }),
      girlAny: await make('Gia', { gender: 'female', preference: 'any' }),
      girlOnly: await make('Gwen', { gender: 'female', preference: 'same' }),
      undisclosed: await make('Uma', { gender: 'undisclosed', preference: 'any' }),
      notAsked: await make('Noa'),
    };
  });
  afterEach(() => app.close());

  /** Files a hoops request for 10 and runs every wave; returns who was invited. */
  const invitedBy = async (requester: User): Promise<string[]> => {
    const result = await createRequest(app.deps, requester, {
      activity: 'basketball',
      spots: 10,
      startsAt: TONIGHT,
      location: 'greg',
      // Each call is a fresh requester while the earlier games are still open.
      fileAnyway: true,
    });
    if (!result.ok) throw new Error(result.reason);
    await app.worker.runUntilIdle();
    for (let i = 0; i < 4; i++) await app.advance(10 * MINUTE);
    const invites = await app.deps.store.invites.listForRequest(result.requestId);
    const names = await Promise.all(
      invites.map(async (i) => (await app.deps.store.users.findById(i.userId))!.firstName!),
    );
    return names.sort();
  };

  it('a girls-only requester invites only girls, whatever their preference', async () => {
    expect(await invitedBy(people.girlOnly!)).toEqual(['Gia']);
  });

  it('a guys-only requester invites only guys', async () => {
    expect(await invitedBy(people.guyOnly!)).toEqual(['Gus']);
  });

  it('a mixed requester never invites anyone who wants their own gender only', async () => {
    expect(await invitedBy(people.girlAny!)).toEqual(['Gus', 'Noa', 'Uma']);
    expect(await invitedBy(people.undisclosed!)).toEqual(['Gia', 'Gus', 'Noa']);
  });

  it('someone not asked yet only joins mixed games', async () => {
    expect(await invitedBy(people.notAsked!)).toEqual(['Gia', 'Gus', 'Uma']);
  });

  it('fixes the rule when the request is filed', async () => {
    const result = await createRequest(app.deps, people.girlOnly!, {
      activity: 'basketball',
      spots: 3,
      startsAt: TONIGHT,
      location: 'greg',
    });
    if (!result.ok) throw new Error(result.reason);
    await setGender(app.deps, people.girlOnly!, { gender: 'female', preference: 'any' });
    expect((await app.deps.store.requests.findById(result.requestId))!.onlyGender).toBe('female');
  });
});
