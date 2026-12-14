// Apply schema.sql to the database.
import 'dotenv/config';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import pg from 'pg';

const __dirname = dirname(fileURLToPath(import.meta.url));
// schema.sql lives at the package root: one level up from scripts/ when run
// from source (tsx), two levels up from dist/scripts/ when run compiled.
const schemaPath = [join(__dirname, '..', 'schema.sql'), join(__dirname, '..', '..', 'schema.sql')].find((p) =>
  existsSync(p)
);
if (!schemaPath) throw new Error('schema.sql not found next to the backend package');
const sql = readFileSync(schemaPath, 'utf8');

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
console.log('Applying schema…');
await client.query(sql);
await client.end();
console.log('Schema applied.');
