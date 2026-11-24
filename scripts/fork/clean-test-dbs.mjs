// Drops the copies tests/databases.ts makes (name_f<pid>_test). Run through clean-test-dbs.sh.
import postgres from "postgres";

const sql = postgres(process.env.URL, { max: Number(process.env.CONCURRENCY || 6), onnotice: () => {} });
const dry = process.env.DRY === "1";
const rows = await sql`SELECT datname FROM pg_database WHERE datname ~ '_f[0-9]+_(test|ci)$' ORDER BY datname`;
console.log(`${dry ? "would drop" : "dropping"} ${rows.length} test databases`);
if (dry) {
  for (const { datname } of rows) console.log(datname);
} else {
  const started = Date.now();
  let done = 0;
  let failed = 0;
  await Promise.all(rows.map(async ({ datname }) => {
    try { await sql`DROP DATABASE IF EXISTS ${sql(datname)} WITH (FORCE)`; done++; }
    catch (error) { failed++; console.error("failed", datname, error.message); }
  }));
  console.log(`dropped ${done}, failed ${failed} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
}
await sql.end();
