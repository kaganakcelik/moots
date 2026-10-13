/**
 * `npm run db:migrate`: applies pending migrations to the database named by
 * DATABASE_URL. Run it as a deploy step, before the new server version starts.
 */
import { connectPostgres } from './client.js';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set.');
  process.exit(1);
}

const handle = connectPostgres(url);
await handle.migrate();
await handle.close();
console.log('Migrations applied.');
