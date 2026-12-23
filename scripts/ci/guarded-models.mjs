/**
 * Which models may verify, review security and take operations decisions, and the least those roles accept
 * (docs/operations/AI-RESOURCE-POLICY.md 8장). It lives in scripts/ci/ (reserved: only the owner merges it) because the
 * merge gates do not look at the model behind a VERIFY or SECURITY record: this list is the only control. The model
 * registry (docs/operations/model-registry.json) is agent-mergeable and describes itself, so it must not decide this.
 */

/**
 * Model id -> class it was accepted as. Adding one widens who may verify: needs the side-by-side check of 8장, or the
 * owner deciding to skip it. 2026-12-23: the 5.6 models were added by that decision, on published evaluations only
 * (no side-by-side run; docs/tasks/MODEL-56.json).
 * @type {Readonly<Record<string, string>>}
 */
export const GUARDED_MODELS = Object.freeze({
  "claude-sonnet-5-6": "standard",
  "claude-opus-5-6": "frontier",
  "claude-sonnet-5-5": "standard",
  "claude-opus-5-5": "frontier",
});

/**
 * Minimum class and effort per guarded role. A better or cheaper model never relaxes them.
 * @type {Readonly<Record<string, {min_class: string, effort: string}>>}
 */
export const FLOORS = Object.freeze({
  operations: { min_class: "frontier", effort: "medium" },
  verify: { min_class: "standard", effort: "medium" },
  "verify-deep": { min_class: "frontier", effort: "high" },
  security: { min_class: "frontier", effort: "high" },
});
