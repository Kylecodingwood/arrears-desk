#!/usr/bin/env node
// Applies migrations/*.sql to DATABASE_URL in filename order. Each file runs in
// its own transaction and is recorded in schema_migrations, so running this
// again is safe: applied files are skipped. An applied file whose contents
// changed is an error: add a new migration instead of editing an old one.
// The runner itself is in migrate-lib.mjs (scenarios use it for the test database).
//
//   npm run db:migrate
//
// Start again from an empty database: dropdb arrears_desk && createdb arrears_desk

import { migrate } from "./migrate-lib.mjs";

try {
  process.loadEnvFile(".env.local");
} catch {
  // No .env.local: rely on the environment (e.g. CI).
}

if (!process.env.DATABASE_URL) {
  console.error("db:migrate: DATABASE_URL is not set. Copy .env.example to .env.local and set it.");
  process.exit(1);
}

try {
  const { ran, total } = await migrate(process.env.DATABASE_URL, (line) => console.log(`db:migrate: ${line}`));
  console.log(
    ran === 0
      ? `db:migrate: up to date (${total} migration(s) already applied)`
      : `db:migrate: applied ${ran} migration(s)`,
  );
} catch (error) {
  console.error(`db:migrate: ${error.message}`);
  process.exit(1);
}
