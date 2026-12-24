/** Migration 0008 on a database that already has plans and metrics: plan_id is backfilled. */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, expect, test } from "vitest";
import { runMigrations } from "../../src/db/migrate.js";
import { assertSafeTestDatabaseUrl, testDatabaseUrl } from "./constants.js";

// A database of its own, so parallel runs on other test databases don't collide.
const url = new URL(testDatabaseUrl());
const name = `${url.pathname.slice(1).replace(/_test$/, "")}_upgrade_test`;
url.pathname = `/${name}`;
const upgradeUrl = assertSafeTestDatabaseUrl(url.toString());

const dir = mkdtempSync(join(tmpdir(), "gymbot-upgrade-"));
const admin = postgres(testDatabaseUrl(), { max: 1, prepare: false, onnotice: () => {} });

beforeAll(async () => {
  await admin.unsafe(`drop database if exists ${name} with (force)`);
  await admin.unsafe(`create database ${name}`);
});

afterAll(async () => {
  await admin.unsafe(`drop database if exists ${name} with (force)`);
  await admin.end({ timeout: 5 });
  rmSync(dir, { recursive: true, force: true });
});

test("backfills metrics with the plan that started first", async () => {
  cpSync("drizzle", dir, { recursive: true });
  const journalPath = join(dir, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8"));
  writeFileSync(
    journalPath,
    JSON.stringify({
      ...journal,
      entries: journal.entries.filter((e: { idx: number }) => e.idx < 8),
    }),
  );
  await runMigrations(upgradeUrl, dir);

  const sql = postgres(upgradeUrl, { max: 1, prepare: false, onnotice: () => {} });
  try {
    // The lowest id is deliberately not the earliest start.
    await sql`insert into plans (id, name, start_date, weeks)
      values (1, 'later', '2027-01-11', 12), (2, 'first', '2026-09-28', 12)`;
    await sql`insert into weekly_metrics (plan_week, metric, value_num, source)
      values (1, 'pullups', 6, 'import'), (2, 'recovery', 3, 'bot')`;

    await runMigrations(upgradeUrl);

    const rows = await sql`select plan_id, plan_week from weekly_metrics order by plan_week`;
    expect(rows.map((r) => [r.plan_id, r.plan_week])).toEqual([
      [2, 1],
      [2, 2],
    ]);
    const [plan] = await sql`select day_focus from plans where id = 2`;
    expect(plan?.day_focus).toBeNull();
    await sql`insert into weekly_metrics (plan_id, plan_week, metric, source)
      values (1, 1, 'pullups', 'bot')`;
    await expect(
      sql`insert into weekly_metrics (plan_id, plan_week, metric, source)
        values (2, 1, 'pullups', 'bot')`,
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      sql`insert into weekly_metrics (plan_week, metric, source) values (3, 'pullups', 'bot')`,
    ).rejects.toMatchObject({ code: "23502" });
  } finally {
    await sql.end({ timeout: 5 });
  }
});
