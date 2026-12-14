// Loads the two sample files through the import service: upload, map, preview,
// decide, commit. Run it on an empty development database; running it again
// changes nothing, because a file that was already imported is not imported twice.
//
//   npm run seed:demo
//
// Every decision gets the most conservative answer (see seed-demo-lib.ts), so a run
// is repeatable and the seed never guesses for staff.

try {
  process.loadEnvFile(".env.local");
} catch {
  // No .env.local: rely on the environment.
}

export {};

async function main() {
  const { seedDemo } = await import("./seed-demo-lib");
  const { pool } = await import("@/lib/db");
  try {
    await seedDemo({ log: (line) => console.log(line) });
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
