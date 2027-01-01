import { config } from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AuthError } from "../errors";
import { hashNewPassword } from "../password";
import { parseSeedAdminEnv } from "../seed";

async function main(): Promise<void> {
  const repoRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../..",
  );
  config({
    path: [path.join(repoRoot, ".env.local"), path.join(repoRoot, ".env")],
    quiet: true,
  });

  const { email, password } = parseSeedAdminEnv(process.env);
  const passwordHash = await hashNewPassword(password);

  let pool: { end(): Promise<void> } | undefined;

  try {
    const dbClient = await import("../../db/client");
    pool = dbClient.pool;
    const { bootstrapAdmin } = await import("../../db/adminUsers");
    const { user, created } = await bootstrapAdmin({ email, passwordHash });
    console.log(
      created
        ? `seed:admin ok: created ADMIN ${user.email} (${user.id})`
        : `seed:admin ok: updated ADMIN ${user.email} (${user.id})`,
    );
  } finally {
    if (pool) await pool.end();
  }
}

main().catch((err: unknown) => {
  if (err instanceof AuthError) {
    console.error(`seed:admin failed [${err.code}]: ${err.message}`);
  } else {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`seed:admin failed: ${message}`);
  }
  process.exitCode = 1;
});
