import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Pool } from "pg";

const DEFAULT_MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../db/migrations",
);

export async function runMigrations(db: Pool, dir?: string): Promise<string[]> {
  const migrationsDir = dir ?? DEFAULT_MIGRATIONS_DIR;

  await db.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       name TEXT PRIMARY KEY,
       applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
     )`,
  );

  const appliedRes = await db.query<{ name: string }>(
    "SELECT name FROM schema_migrations",
  );
  const applied = new Set(appliedRes.rows.map((row) => row.name));

  const entries = await readdir(migrationsDir);
  const files = entries.filter((name) => name.endsWith(".sql")).sort();

  const newlyApplied: string[] = [];

  for (const file of files) {
    if (applied.has(file)) continue;

    const sql = await readFile(path.join(migrationsDir, file), "utf8");
    const client = await db.connect();

    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [
        file,
      ]);
      await client.query("COMMIT");
      newlyApplied.push(file);
    } catch (err) {
      await client.query("ROLLBACK");
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`Migration ${file} failed: ${message}`, { cause: err });
    } finally {
      client.release();
    }
  }

  return newlyApplied;
}

async function runCli(): Promise<void> {
  await import("dotenv/config");
  const { pool } = await import("./client");
  try {
    const applied = await runMigrations(pool);
    if (applied.length === 0) {
      console.log("no pending migrations");
    } else {
      console.log(`applied: ${applied.join(", ")}`);
    }
  } finally {
    await pool.end();
  }
}

function isCliEntry(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry) === fileURLToPath(import.meta.url);
}

if (isCliEntry()) {
  runCli().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`db:migrate failed: ${message}`, { cause: err });
    process.exitCode = 1;
  });
}
