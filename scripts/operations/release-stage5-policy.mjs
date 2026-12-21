// Release 2026-12 (단계 5 + M-3): the migrations that must be pending on
// Production, and the pure checks around them. Used by release-stage5.mjs.
// Production's last migration before this release is 20261125010000_upload_intents.
export const BASE_MIGRATION = "20261125010000_upload_intents";
export const RELEASE_MIGRATIONS = [
  "20261216000000_keyword_alert_active_until",
  "20261217000000_stage5_ownership_feedback",
  "20261217100000_stage5_rating_consent",
];

// local: { name: sha256 hex of migration.sql } (sorted by name when iterated)
// rows:  _prisma_migrations rows { migration_name, checksum, applied, rolled_back }
// Returns the pending names; throws on anything but a clean history.
export function checkMigrationState(local, rows, expected = RELEASE_MIGRATIONS) {
  const names = Object.keys(local).sort();
  if (rows.some((r) => !r.applied && !r.rolled_back)) throw new Error("Unfinished migration row; stop");
  const applied = new Map(rows.filter((r) => r.applied && !r.rolled_back).map((r) => [r.migration_name, r.checksum]));
  for (const [name, checksum] of applied) {
    if (!(name in local)) throw new Error(`Database has a migration this checkout does not know: ${name}`);
    if (local[name] !== checksum) throw new Error(`Checksum differs for ${name}`);
  }
  const pending = names.filter((n) => !applied.has(n));
  // Applied history must be a prefix: nothing pending may sort before an applied one.
  const lastApplied = [...applied.keys()].sort().pop();
  if (pending.some((n) => lastApplied && n < lastApplied)) throw new Error("A pending migration sorts before an applied one");
  if (JSON.stringify(pending) !== JSON.stringify(expected)) {
    throw new Error(`Pending migrations differ from the approved release list: ${JSON.stringify(pending)}`);
  }
  return pending;
}

// Objects the release migrations must leave behind (read-only verification).
export const EXPECTED_COLUMNS = [
  ["KeywordAlert", "active_until"],
  ["PostReturn", "confirmed_at"], ["PostReturn", "owner_rating"], ["PostReturn", "finder_rating"],
  ["PostReturn", "owner_rating_consent_at"], ["PostReturn", "finder_rating_consent_at"],
  ["ThankNote", "sender_public_at"], ["ChatRoom", "via_recommendation"],
];
export const EXPECTED_TABLES = ["OwnershipCheck", "RecommendationFeedback"]; // RLS on, no anon/authenticated grants
