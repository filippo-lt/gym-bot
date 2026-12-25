import "./load-env.js";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DateTime } from "luxon";
import { backupFiles, buildBackup } from "../src/backup/export.js";
import { APP_TIMEZONE } from "../src/config/constants.js";
import { closeDb, getDb } from "../src/db/client.js";

const now = new Date();
try {
  const built = await buildBackup(getDb(), now);
  const files = backupFiles(built, now, { allowGzip: false });
  // The Rome time goes in the name, and "wx" never overwrites an earlier backup.
  const time = DateTime.fromJSDate(now, { zone: APP_TIMEZONE }).toFormat("HHmm");
  mkdirSync("backups", { recursive: true });
  for (const f of [files.json, files.zip]) {
    const path = join("backups", f.name.replace(/\d{4}-\d{2}-\d{2}/, `$&-${time}`));
    writeFileSync(path, f.data, { flag: "wx" });
    console.log(`${path} (${(f.data.length / 1024).toFixed(1)} KB)`);
  }
} finally {
  await closeDb();
}
