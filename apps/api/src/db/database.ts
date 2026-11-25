import { readdir, readFile } from "node:fs/promises";
import postgres from "postgres";

export type Sql = postgres.Sql;

const MIGRATIONS_DIR = new URL("./migrations/", import.meta.url);

export function connect(url: string): Sql {
  return postgres(url, { max: 5, onnotice: () => {} });
}

export async function migrate(sql: Sql): Promise<string[]> {
  await sql`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `;
  const applied = new Set(
    (await sql<{ version: string }[]>`SELECT version FROM schema_migrations`).map((r) => r.version),
  );
  const pending = (await readdir(MIGRATIONS_DIR))
    .filter((file) => file.endsWith(".sql") && !applied.has(file))
    .sort();

  for (const file of pending) {
    const script = await readFile(new URL(file, MIGRATIONS_DIR), "utf8");
    await sql.begin(async (tx) => {
      await tx.unsafe(script);
      await tx`INSERT INTO schema_migrations (version) VALUES (${file})`;
    });
  }
  return pending;
}
