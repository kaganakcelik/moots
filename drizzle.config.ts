import { defineConfig } from 'drizzle-kit';

// Used only by `npm run db:generate` to turn schema changes into SQL
// migration files. Applying migrations happens in src/adapters/db/migrate.ts.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/adapters/db/schema.ts',
  out: './drizzle',
});
