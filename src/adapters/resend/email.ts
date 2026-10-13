/**
 * The Resend implementation of the email port. moots sends exactly one kind
 * of email: the link that verifies a UT address.
 */
import type { EmailSender } from '../../ports/services.js';

export interface ResendOptions {
  apiKey: string;
  /** The From header, e.g. `moots <verify@bemoots.com>`. The domain must be verified in Resend. */
  from: string;
  /** For tests. Defaults to the global fetch. */
  fetch?: typeof fetch;
}

export class ResendEmail implements EmailSender {
  private readonly fetch: typeof fetch;

  constructor(private readonly options: ResendOptions) {
    this.fetch = options.fetch ?? fetch;
  }

  async sendVerification(to: string, link: string): Promise<void> {
    // Plain and short on purpose: university mail filters are suspicious of
    // marketing-style email, and a simple message is more likely to land in
    // the inbox. The link leads to a page with a confirm button, not straight
    // to verification, because mail scanners open every link.
    const text = [
      'Tap the link below to verify your UT email for moots.',
      '',
      link,
      '',
      "It works for one hour. If you didn't ask for this, you can ignore it.",
    ].join('\n');
    const html =
      `<p>Tap the button below to verify your UT email for moots.</p>` +
      `<p><a href="${link}" style="display:inline-block;padding:12px 20px;background:#111;color:#fff;border-radius:8px;text-decoration:none">Verify my email</a></p>` +
      `<p style="color:#666;font-size:13px">It works for one hour. If you didn't ask for this, you can ignore it.</p>`;

    const response = await this.fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.options.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: this.options.from,
        to: [to],
        subject: 'Verify your UT email for moots',
        text,
        html,
      }),
    });
    if (!response.ok) {
      throw new Error(
        `Resend failed with ${response.status}: ${(await response.text()).slice(0, 500)}`,
      );
    }
  }
}
