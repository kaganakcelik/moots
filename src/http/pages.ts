/**
 * The only web pages a user ever sees: the email verification screens.
 *
 * Everything else happens in iMessage. These are small, self-contained HTML
 * strings with no scripts and no external assets, so they load instantly from
 * an email on a phone.
 */
import type { LinkStatus } from '../app/onboarding.js';

function layout(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title}</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
         font: 17px/1.5 -apple-system, system-ui, sans-serif; }
  main { max-width: 22rem; text-align: center; }
  h1 { font-size: 1.6rem; margin: 0 0 .5rem; }
  p { margin: 0 0 1.5rem; opacity: .75; }
  button, a.button { display: inline-block; font: inherit; font-weight: 600; padding: 14px 28px;
         border: 0; border-radius: 12px; background: #0a84ff; color: #fff; text-decoration: none;
         cursor: pointer; }
</style>
</head>
<body><main>${body}</main></body>
</html>`;
}

/** Shown when the link is opened. Verification happens only when the button is pressed. */
export function confirmPage(): string {
  return layout(
    'Verify your email',
    `<h1>one tap left</h1>
<p>Confirm this is your UT email and you're in.</p>
<form method="post"><button type="submit">Verify my email</button></form>`,
  );
}

/** Shown after a successful confirmation. `smsNumber` adds a way back to the thread. */
export function successPage(smsNumber: string | null): string {
  const back = smsNumber ? `<a class="button" href="sms:${smsNumber}">Back to iMessage</a>` : '';
  return layout(
    "You're verified",
    `<h1>you're verified</h1>
<p>Head back to iMessage. moots just texted you.</p>${back}`,
  );
}

const PROBLEMS: Record<Exclude<LinkStatus, 'valid' | 'used'> | 'email_taken', [string, string]> = {
  invalid: ["this link doesn't work", 'Text moots your UT email again to get a new one.'],
  expired: ['this link expired', 'Text moots "resend" to get a fresh one.'],
  email_taken: [
    'that email is already in use',
    'It is linked to another number. Text moots a different UT email.',
  ],
};

export function problemPage(reason: keyof typeof PROBLEMS): string {
  const [heading, detail] = PROBLEMS[reason];
  return layout('moots', `<h1>${heading}</h1><p>${detail}</p>`);
}
