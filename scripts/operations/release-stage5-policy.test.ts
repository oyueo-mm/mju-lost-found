import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { BASE_MIGRATION, checkMigrationState, RELEASE_MIGRATIONS } from "./release-stage5-policy.mjs";

const dirs = readdirSync("prisma/migrations", { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
const sha = (n: string) => createHash("sha256").update(readFileSync(`prisma/migrations/${n}/migration.sql`)).digest("hex");
const local = Object.fromEntries(dirs.map((n) => [n, sha(n)]));
const row = (n: string, extra = {}) => ({ migration_name: n, checksum: local[n], applied: true, rolled_back: false, ...extra });
const base = dirs.filter((n) => n <= BASE_MIGRATION);

it("lists exactly the migrations after Production's base, in order", () => {
  // A new migration in the checkout forces a reviewed update of the release list.
  expect(dirs.filter((n) => n > BASE_MIGRATION)).toEqual(RELEASE_MIGRATIONS);
});
it("accepts the Production state before and the finished state after", () => {
  expect(checkMigrationState(local, base.map((n) => row(n)))).toEqual(RELEASE_MIGRATIONS);
  expect(() => checkMigrationState(local, dirs.map((n) => row(n)))).toThrow("differ");
});
it("refuses unfinished, unknown, altered and partially applied history", () => {
  expect(() => checkMigrationState(local, [...base.map((n) => row(n)), row(RELEASE_MIGRATIONS[0], { applied: false })])).toThrow("Unfinished");
  expect(() => checkMigrationState(local, [...base.map((n) => row(n)), row("zzz_unknown")])).toThrow("does not know");
  expect(() => checkMigrationState(local, [row(base[0], { checksum: "x" })])).toThrow("Checksum");
  expect(() => checkMigrationState(local, [...base, RELEASE_MIGRATIONS[0]].map((n) => row(n)))).toThrow("differ");
});
