/**
 * `npm run linq:subscribe -- https://your-public-host`
 *
 * Creates the Linq webhook subscription that delivers inbound texts to this
 * server, and prints the signing secret. Linq shows that secret only once, in
 * the response to this call, so there is nowhere in a dashboard to look it up
 * later: copy it into LINQ_WEBHOOK_SECRET straight away. If it is lost, delete
 * the subscription in Linq and run this again.
 *
 * Needs LINQ_API_KEY in the environment (or .env).
 */
import { z } from 'zod';

/** The payload shape `adapters/linq/webhook.ts` parses. Chosen via the target URL. */
const WEBHOOK_VERSION = '2026-02-03';

const apiKey = process.env.LINQ_API_KEY;
const host = process.argv[2]?.replace(/\/$/, '');

if (!apiKey || !host || !/^https:\/\//.test(host)) {
  console.error(
    'Usage: npm run linq:subscribe -- https://your-public-host\n' +
      'Set LINQ_API_KEY in .env first. The host must be https and reachable from the internet\n' +
      '(for local testing, the address printed by `ngrok http 3000`).',
  );
  process.exit(1);
}

const targetUrl = `${host}/webhooks/linq?version=${WEBHOOK_VERSION}`;
const response = await fetch('https://api.linqapp.com/api/partner/v3/webhook-subscriptions', {
  method: 'POST',
  headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ target_url: targetUrl, subscribed_events: ['message.received'] }),
});

const text = await response.text();
if (!response.ok) {
  console.error(`Linq refused the subscription (${response.status}):\n${text}`);
  process.exit(1);
}

const parsed = z.object({ signing_secret: z.string() }).safeParse(JSON.parse(text) as unknown);
if (!parsed.success) {
  // Print the whole response rather than lose a secret that cannot be fetched again.
  console.error(`Subscription created, but no signing_secret was found. Full response:\n${text}`);
  process.exit(1);
}

console.log(`Subscription created for ${targetUrl}\n`);
console.log('Add these to .env, then restart the server:\n');
console.log(`LINQ_WEBHOOK_SECRET=${parsed.data.signing_secret}`);
console.log(`PUBLIC_BASE_URL=${host}`);
