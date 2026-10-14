import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  checkVerificationLink,
  confirmVerification,
  resendVerification,
  setInterests,
  setName,
  submitEmail,
} from '../../src/app/onboarding.js';
import type { User } from '../../src/domain/types.js';
import { createTestApp, HOUR, MINUTE, type TestApp } from '../helpers.js';

const PHONE = '+15125550100';

describe('onboarding', () => {
  let app: TestApp;
  let user: User;
  const reload = async () => (user = (await app.deps.store.users.findById(user.id))!);

  beforeEach(async () => {
    app = await createTestApp();
    user = (await app.deps.store.users.findOrCreateByPhone(PHONE, app.clock.now())).user;
  });
  afterEach(() => app.close());

  it('starts a new number as a bare record awaiting a name', () => {
    expect(user).toMatchObject({ phone: PHONE, firstName: null, onboardingStep: 'awaiting_name' });
  });

  it('walks name -> email -> link -> interests -> active', async () => {
    expect(await setName(app.deps, user, 'kagan akcelik')).toEqual({
      ok: true,
      firstName: 'Kagan',
    });
    expect((await reload()).onboardingStep).toBe('awaiting_email');

    expect(await submitEmail(app.deps, user, 'its ka123@my.utexas.edu')).toEqual({
      ok: true,
      email: 'ka123@my.utexas.edu',
    });
    expect((await reload()).onboardingStep).toBe('awaiting_verification');
    // The address is not on the profile until the link is confirmed.
    expect(user.email).toBeNull();

    const token = app.email.lastTokenFor('ka123@my.utexas.edu')!;
    expect(app.email.sent[0]!.link).toBe(`https://go.test/verify/${token}`);

    expect(await confirmVerification(app.deps, token)).toEqual({
      ok: true,
      alreadyVerified: false,
    });
    await reload();
    expect(user).toMatchObject({
      email: 'ka123@my.utexas.edu',
      onboardingStep: 'awaiting_interests',
    });
    expect(user.emailVerifiedAt).not.toBeNull();
    // Confirming texts the interests question without the user asking.
    expect(app.messaging.lastTextTo(PHONE)).toContain('what are you down for?');

    expect(
      await setInterests(app.deps, user, {
        activities: ['basketball', 'running'],
        other: ['Knitting'],
      }),
    ).toEqual({ ok: true, onboardingJustCompleted: true });
    expect((await reload()).onboardingStep).toBe('active');
    expect(await app.deps.store.users.getInterests(user.id)).toEqual({
      activities: expect.arrayContaining(['basketball', 'running']) as unknown,
      other: ['knitting'],
    });
  });

  it('refuses a non-UT address and sends nothing', async () => {
    expect(await submitEmail(app.deps, user, 'jane@gmail.com')).toEqual({
      ok: false,
      reason: 'not_ut',
    });
    expect(app.email.sent).toHaveLength(0);
  });

  it('does not verify when the link is only opened', async () => {
    await submitEmail(app.deps, user, 'jane@utexas.edu');
    const token = app.email.lastTokenFor('jane@utexas.edu')!;
    // A mail scanner fetching the page is a status check, not a confirmation.
    expect(await checkVerificationLink(app.deps, token)).toBe('valid');
    expect((await reload()).emailVerifiedAt).toBeNull();
  });

  it('expires a link after an hour', async () => {
    await submitEmail(app.deps, user, 'jane@utexas.edu');
    const token = app.email.lastTokenFor('jane@utexas.edu')!;
    app.clock.advance(HOUR + MINUTE);
    expect(await checkVerificationLink(app.deps, token)).toBe('expired');
    expect(await confirmVerification(app.deps, token)).toEqual({ ok: false, reason: 'expired' });
  });

  it('treats a second button press as success without re-sending the question', async () => {
    await submitEmail(app.deps, user, 'jane@utexas.edu');
    const token = app.email.lastTokenFor('jane@utexas.edu')!;
    await confirmVerification(app.deps, token);
    const textsBefore = app.messaging.texts.length;
    expect(await confirmVerification(app.deps, token)).toEqual({ ok: true, alreadyVerified: true });
    expect(app.messaging.texts).toHaveLength(textsBefore);
  });

  it('kills the old link when a new one is sent', async () => {
    await submitEmail(app.deps, user, 'jane@utexas.edu');
    const first = app.email.lastTokenFor('jane@utexas.edu')!;
    await reload();
    expect((await resendVerification(app.deps, user)).ok).toBe(true);
    const second = app.email.lastTokenFor('jane@utexas.edu')!;

    expect(second).not.toBe(first);
    expect(await checkVerificationLink(app.deps, first)).toBe('expired');
    expect(await checkVerificationLink(app.deps, second)).toBe('valid');
  });

  it('lets the user swap to a different address', async () => {
    await submitEmail(app.deps, user, 'typo@utexas.edu');
    await reload();
    expect(await submitEmail(app.deps, user, 'right@utexas.edu')).toEqual({
      ok: true,
      email: 'right@utexas.edu',
    });
    await confirmVerification(app.deps, app.email.lastTokenFor('right@utexas.edu')!);
    expect((await reload()).email).toBe('right@utexas.edu');
  });

  it('limits verification emails to 3 per hour', async () => {
    for (let i = 0; i < 3; i++) {
      expect((await submitEmail(app.deps, user, 'jane@utexas.edu')).ok).toBe(true);
    }
    expect(await submitEmail(app.deps, user, 'jane@utexas.edu')).toEqual({
      ok: false,
      reason: 'too_many_attempts',
    });
    app.clock.advance(HOUR + MINUTE);
    expect((await submitEmail(app.deps, user, 'jane@utexas.edu')).ok).toBe(true);
  });

  it('refuses an address already verified on another number', async () => {
    await submitEmail(app.deps, user, 'jane@utexas.edu');
    await confirmVerification(app.deps, app.email.lastTokenFor('jane@utexas.edu')!);

    const other = (await app.deps.store.users.findOrCreateByPhone('+15125550199', app.clock.now()))
      .user;
    expect(await submitEmail(app.deps, other, 'jane@utexas.edu')).toEqual({
      ok: false,
      reason: 'email_taken',
    });
  });

  it('will not save interests before the email is verified', async () => {
    expect(await setInterests(app.deps, user, { activities: ['basketball'], other: [] })).toEqual({
      ok: false,
      reason: 'not_verified',
    });
  });
});
