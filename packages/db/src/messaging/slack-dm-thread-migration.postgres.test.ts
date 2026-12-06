import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { describe, expect, it } from "vitest";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

describePostgres("Slack DM thread migration (PostgreSQL)", () => {
  it("points a DM stored as one of its threads back at the DM, and leaves the rest", async () => {
    const pool = new Pool({ connectionString: databaseUrl });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // A temporary table shadows the real one; this test never alters real rows.
      await client.query(
        `CREATE TEMP TABLE messaging_identities (id TEXT PRIMARY KEY, "dmThreadId" TEXT) ON COMMIT DROP`,
      );
      await client.query(
        `INSERT INTO messaging_identities (id, "dmThreadId") VALUES
          ('thread', 'slack:D123:1700000000.000100'),
          ('installed', 'slack~inst1:D123:1700000000.000100'),
          ('dm', 'slack:D123:'),
          ('channel', 'slack:C123:1700000000.000100'),
          ('other', 'telegram:42'),
          ('none', NULL)`,
      );
      await client.query(
        await readFile(
          new URL(
            "../../prisma/migrations/20270116120000_slack_dm_thread_ids/migration.sql",
            import.meta.url,
          ),
          "utf8",
        ),
      );
      expect(
        (await client.query(`SELECT id, "dmThreadId" FROM messaging_identities ORDER BY id`)).rows,
      ).toEqual([
        { id: "channel", dmThreadId: "slack:C123:1700000000.000100" },
        { id: "dm", dmThreadId: "slack:D123:" },
        { id: "installed", dmThreadId: "slack~inst1:D123:" },
        { id: "none", dmThreadId: null },
        { id: "other", dmThreadId: "telegram:42" },
        { id: "thread", dmThreadId: "slack:D123:" },
      ]);
    } finally {
      await client.query("ROLLBACK");
      client.release();
      await pool.end();
    }
  });
});
