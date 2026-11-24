#!/usr/bin/env node
// Run the WSL copy of pg_dump/pg_restore for a Windows checkout: the test database runs inside WSL,
// so the connection URL is used unchanged; a drive-letter path (pg_dump --file, pg_restore's dump)
// is translated to /mnt/<drive>. Set PG_CLIENT='["<node>","scripts/fork/pg-wsl.mjs"]' to use it.
//
// Arguments travel as a NUL-separated file, not on a command line: a connection URL carries '&' and
// spaces, and a Windows command line splits on the first one it meets.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const [tool, ...args] = process.argv.slice(2);
if (tool !== "pg_dump" && tool !== "pg_restore") {
  console.error("usage: pg-wsl.mjs pg_dump|pg_restore [args...]");
  process.exit(2);
}
// libpq reads its credentials from the environment (backup.ts puts them there, never in argv).
// WSL only imports Windows variables listed in WSLENV.
const shared = ["PGPASSWORD", "PGUSER", "PGCONNECT_TIMEOUT", "PGSSLMODE", "PGOPTIONS"].filter((name) => process.env[name] !== undefined);
const WSLENV = [process.env.WSLENV, ...shared].filter(Boolean).join(":");
const translate = (arg) =>
  /^[A-Za-z]:[\\/]/.test(arg) ? "/mnt/" + arg[0].toLowerCase() + arg.slice(2).replace(/\\/g, "/") : arg;

const dir = mkdtempSync(path.join(tmpdir(), "pg-wsl-"));
const file = path.join(dir, "argv");
const script = 'mapfile -d "" -t a < "$1" || exit; exec "$' + '{a[@]}"';
try {
  // Each argument ends with NUL; the reader splits on it, so nothing is re-quoted on the way.
  writeFileSync(file, [tool, ...args.map(translate)].map((arg) => arg + "\0").join(""));
  const { status } = spawnSync("wsl", ["-e", "bash", "-c", script, "sh", translate(file)], {
    stdio: "inherit",
    env: { ...process.env, WSLENV },
  });
  process.exit(status ?? 1);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
