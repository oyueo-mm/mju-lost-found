/**
 * MJU Find independent-verification record (docs/operations/DELIVERY-POLICY.md §4). Ported from YachtLab
 * scripts/ci/verification.mjs with the MJU line format:
 *
 *   MJU-FIND-VERIFY sha=<40-hex HEAD> risk=<low|medium|high> result=pass blockers=0 scope=<검증 범위, 공백 없이>
 *
 * One PR comment line, written by the owner's account (agent sessions comment as the owner). A record counts for
 * exactly the commit it names; a new commit makes it stale. Carrying a record to another SHA is allowed only when the
 * PR's own diff is proven identical (samePrChange), i.e. the later commit only merged `vercel` in.
 */
// Kept local (not imported from pr-risk.mjs) so pr-risk -> github-read -> verification has no import cycle.
const RISKS = ["low", "medium", "high"];

export const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
export const VERIFY_LINE = /^MJU-FIND-VERIFY\s+((?:[a-z_]+=\S+\s*)+)$/m;

export function formatVerification({ sha, risk, result = "pass", blockers = 0, scope }) {
  const line = `MJU-FIND-VERIFY sha=${sha} risk=${risk} result=${result} blockers=${blockers} scope=${String(scope).replace(/\s+/g, "_")}`;
  if (!parseVerification(line)) throw new Error("invalid verification record: sha must be 40 hex, risk low|medium|high, blockers a number");
  return line;
}

export function parseVerification(body) {
  const m = VERIFY_LINE.exec(String(body ?? ""));
  if (!m) return null;
  const kv = Object.fromEntries(m[1].trim().split(/\s+/).map((p) => p.split(/=(.*)/s).slice(0, 2)));
  if (!/^[0-9a-f]{40}$/.test(kv.sha ?? "") || !RISKS.includes(kv.risk) || !/^\d+$/.test(kv.blockers ?? "") || !kv.result) return null;
  return { sha: kv.sha, risk: kv.risk, result: kv.result, blockers: Number(kv.blockers), scope: kv.scope ?? "" };
}

function trustedRecords(comments) {
  const out = [];
  for (const c of comments ?? []) {
    if (!TRUSTED.has(c.author_association)) continue;
    const v = parseVerification(c.body);
    if (v) out.push({ ...v, at: c.created_at, url: c.html_url ?? null });
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

/** Newest trusted record for exactly this head; records for other heads are counted as stale. */
export function findVerification(comments, headSha) {
  const records = trustedRecords(comments);
  return { current: records.find((r) => r.sha === headSha) ?? null, stale: records.filter((r) => r.sha !== headSha).length };
}

/** Added/removed lines per file, hunk headers dropped (line numbers move when `vercel` changes above the hunks). */
export function changeFingerprint(files) {
  const out = new Map();
  for (const f of files ?? []) {
    if (typeof f.patch !== "string") return null;
    out.set(f.filename, `${f.status ?? ""}|${f.previous_filename ?? ""}\n${f.patch.split("\n").filter((l) => /^[+-]/.test(l)).join("\n")}`);
  }
  return out;
}

/** True only when the PR's own change is identical at both heads and both diffs were fully readable. */
export function samePrChange(filesThen, filesNow, { complete = true } = {}) {
  if (!complete) return false;
  const a = changeFingerprint(filesThen), b = changeFingerprint(filesNow);
  if (!a || !b || a.size === 0 || a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
}

/** The record another head may inherit: the newest trusted record overall, and only if it is a clean pass. */
export function pickInheritable(comments, headSha) {
  const records = trustedRecords(comments);
  if (records.some((r) => r.sha === headSha)) return null;
  const newest = records[0];
  return newest && newest.result === "pass" && newest.blockers === 0 ? newest : null;
}
