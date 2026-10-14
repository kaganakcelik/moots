/**
 * Environment configuration, validated once at startup.
 *
 * The server refuses to boot with a missing or malformed value. Failing at
 * startup with a readable message beats failing at 2am on the first request
 * that happens to need the variable.
 */
import { z } from 'zod';

/** Treats an empty string (a blank line in .env) the same as "not set". */
const optional = z
  .string()
  .optional()
  .transform((v) => (v === undefined || v.trim() === '' ? undefined : v.trim()));

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    PUBLIC_BASE_URL: z.string().url().default('http://localhost:3000'),
    DATABASE_URL: optional,
    ANTHROPIC_API_KEY: optional,
    AGENT_MODEL: z.string().default('claude-haiku-5-5'),
    MESSAGING_PROVIDER: z.enum(['console', 'photon']).default('console'),
    SPECTRUM_PROJECT_ID: optional,
    SPECTRUM_PROJECT_SECRET: optional,
    // The number people text, shown on the verification page. On Photon's free
    // plan each tester may be given a different one, so it can be left empty.
    MOOTS_NUMBER: optional,
    EMAIL_PROVIDER: z.enum(['console', 'resend']).default('console'),
    RESEND_API_KEY: optional,
    EMAIL_FROM: z.string().default('moots <verify@bemoots.com>'),
    ADMIN_TOKEN: optional,
    TOS_URL: optional,
  })
  .superRefine((env, ctx) => {
    const require = (key: keyof typeof env, why: string) => {
      if (!env[key]) ctx.addIssue({ code: 'custom', path: [key], message: `required ${why}` });
    };
    if (env.MESSAGING_PROVIDER === 'photon') {
      require('SPECTRUM_PROJECT_ID', 'when MESSAGING_PROVIDER=photon');
      require('SPECTRUM_PROJECT_SECRET', 'when MESSAGING_PROVIDER=photon');
    }
    if (env.EMAIL_PROVIDER === 'resend') require('RESEND_API_KEY', 'when EMAIL_PROVIDER=resend');
    if (env.NODE_ENV === 'production') {
      require('DATABASE_URL', 'in production');
      require('ADMIN_TOKEN', 'in production');
    }
  });

export type Env = z.infer<typeof schema>;

/**
 * Parses and validates the environment.
 * @throws Error listing every invalid variable, so they can all be fixed in one pass.
 */
export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const result = schema.safeParse(source);
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid environment configuration:\n${lines.join('\n')}`);
  }
  return result.data;
}
