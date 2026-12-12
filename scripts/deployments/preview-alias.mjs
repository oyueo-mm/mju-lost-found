#!/usr/bin/env node
// Fixed Preview address and Preview storage cleanup for the ISOLATED Preview project
// (docs/operations/PREVIEW-ISOLATION.md 4장). Runs in deploy-preview.yml's token job.
//
//   node scripts/deployments/preview-alias.mjs check
//       before deploying: the linked project is the Preview project (never Production)
//   node scripts/deployments/preview-alias.mjs assign <deployment-url>
//       point mju-lost-found-preview.vercel.app at that READY Preview deployment
//   node scripts/deployments/preview-alias.mjs prune [--keep 3] [--dry-run]
//       delete older Preview deployments of the Preview project, keeping the newest
//       READY ones and whatever the fixed address points at
//
// Env: VERCEL_TOKEN (project-scoped to the Preview project), VERCEL_ORG_ID, VERCEL_PROJECT_ID.
//
// Why REST and not `vercel alias set`: the CLI loads the account (/v2/user) first, which a
// project-scoped token is denied (docs/CI_CD.md 4-1). The REST call needs only the deployment.
//
// Refuses, before any write, unless ALL hold (fail-closed):
//   * VERCEL_PROJECT_ID is not the Production project and the project's name is mju-find-preview;
//   * the deployment belongs to that project, is READY and is not a production deployment;
//   * the alias is the one fixed name (never an argument).
// Prune never deletes a production-target deployment, the aliased one, or the newest `keep`.
import { PREVIEW_ALIAS, PROJECT_ID as PRODUCTION_PROJECT_ID } from "../../src/lib/devstats/vercelDeployment.mjs";

export const PREVIEW_PROJECT_NAME = "mju-find-preview";
export const DEFAULT_KEEP = 3;
export const MAX_DELETES_PER_RUN = 10;

/** Pure. @param {{projectId?: string, project?: any}} p @returns {string[]} problems */
export function projectProblems({ projectId, project }) {
  const out = [];
  if (!/^prj_[A-Za-z0-9]+$/.test(projectId ?? "")) out.push("VERCEL_PROJECT_ID is missing or malformed");
  if (projectId === PRODUCTION_PROJECT_ID) out.push("VERCEL_PROJECT_ID is the Production project: refusing");
  if (project?.id !== projectId) out.push("the token did not return this project");
  if (project?.name !== PREVIEW_PROJECT_NAME) out.push(`project name is ${project?.name ?? "unknown"}, expected ${PREVIEW_PROJECT_NAME}`);
  return out;
}

/** Pure. The token's answer for the Production project must be a denial (401/403/404). @param {number | null} status */
export function productionDeniedProblems(status) {
  return [401, 403, 404].includes(status ?? 0) ? [] : [`the token can read the Production project (HTTP ${status ?? "error"}): not a Preview-only token`];
}

/** Pure. @param {any} d deployment (v13) @param {string} projectId @returns {string[]} */
export function deploymentProblems(d, projectId) {
  const out = [];
  if (!/^dpl_[A-Za-z0-9]+$/.test(d?.id ?? "")) out.push("deployment not found");
  if (d?.projectId !== projectId) out.push("deployment belongs to another project");
  if ((d?.readyState ?? d?.state) !== "READY") out.push(`deployment is ${d?.readyState ?? d?.state ?? "unknown"}, not READY`);
  if (d?.target === "production") out.push("deployment is a production deployment");
  return out;
}

/** Pure. Host of a https://<deployment>.vercel.app URL, or null. @param {string} url */
export function deploymentHost(url) {
  const m = /^https:\/\/([a-z0-9-]+-[a-z0-9]{9}-oyueo\.vercel\.app)\/?$/.exec(String(url ?? "").trim());
  return m ? m[1] : null;
}

/**
 * Pure. Which deployments to delete. `list` = /v6/deployments entries (uid, created, state|readyState, target).
 * @param {any[]} list @param {{keep?: number, protect?: string[]}} opts @returns {string[]} ids
 */
export function pruneCandidates(list, { keep = DEFAULT_KEEP, protect = [] } = {}) {
  if (!Number.isInteger(keep) || keep < 1) throw new Error("keep must be a positive integer");
  // the list is already the Preview project's (projectId query, project-scoped token); the name is checked again
  const sorted = [...(list ?? [])].filter((d) => /^dpl_/.test(d?.uid ?? "") && d.name === PREVIEW_PROJECT_NAME).sort((a, b) => Number(b.created ?? 0) - Number(a.created ?? 0));
  const state = (d) => d.readyState ?? d.state;
  const keepIds = new Set([...protect, ...sorted.filter((d) => state(d) === "READY").slice(0, keep).map((d) => d.uid)]);
  return sorted
    .filter((d) => !keepIds.has(d.uid) && d.target !== "production" && ["READY", "ERROR", "CANCELED"].includes(state(d)))
    .slice(0, MAX_DELETES_PER_RUN)
    .map((d) => d.uid);
}

async function api(method, path, body) {
  const team = process.env.VERCEL_ORG_ID;
  const sep = path.includes("?") ? "&" : "?";
  const res = await fetch(`https://api.vercel.com${path}${sep}teamId=${encodeURIComponent(team ?? "")}`, {
    method,
    headers: { Authorization: `Bearer ${process.env.VERCEL_TOKEN}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, json };
}

async function checkedProject() {
  const projectId = process.env.VERCEL_PROJECT_ID;
  if (!process.env.VERCEL_TOKEN || !process.env.VERCEL_ORG_ID) throw new Error("VERCEL_TOKEN and VERCEL_ORG_ID are required");
  const r = await api("GET", `/v9/projects/${encodeURIComponent(projectId ?? "")}`);
  const problems = projectProblems({ projectId, project: r.status === 200 ? r.json : null });
  // every run re-proves the boundary the setup measured once: this token must not see the Production project
  const prod = await api("GET", `/v9/projects/${PRODUCTION_PROJECT_ID}`);
  problems.push(...productionDeniedProblems(prod.status));
  if (problems.length) throw new Error(`refusing: ${problems.join("; ")}`);
  return projectId;
}

async function assign(url) {
  const projectId = await checkedProject();
  const host = deploymentHost(url);
  if (!host) throw new Error("expected a https://<name>-<hash>-oyueo.vercel.app deployment URL");
  const d = await api("GET", `/v13/deployments/${host}`);
  const problems = deploymentProblems(d.status === 200 ? d.json : null, projectId);
  if (problems.length) throw new Error(`refusing: ${problems.join("; ")}`);
  const a = await api("POST", `/v2/deployments/${d.json.id}/aliases`, { alias: PREVIEW_ALIAS });
  if (a.status !== 200 && a.status !== 201) throw new Error(`alias request failed: HTTP ${a.status} ${a.json?.error?.code ?? ""}`.trim());
  const check = await api("GET", `/v13/deployments/${PREVIEW_ALIAS}`);
  if (check.json?.id !== d.json.id) throw new Error(`alias set, but ${PREVIEW_ALIAS} resolves to ${check.json?.id ?? "unknown"}`);
  console.log(`fixed address ${PREVIEW_ALIAS} -> ${d.json.id}`);
  return d.json.id;
}

async function prune(keep, dryRun) {
  const projectId = await checkedProject();
  const list = await api("GET", `/v6/deployments?projectId=${projectId}&limit=100`);
  if (list.status !== 200) throw new Error(`cannot list deployments: HTTP ${list.status}`);
  const aliased = await api("GET", `/v13/deployments/${PREVIEW_ALIAS}`);
  // If the fixed address cannot be resolved, protect nothing extra but keep one more READY deployment than asked.
  const protect = aliased.json?.projectId === projectId ? [aliased.json.id] : [];
  const ids = pruneCandidates(list.json?.deployments ?? [], { keep: protect.length ? keep : keep + 1, protect });
  for (const id of ids) {
    if (dryRun) { console.log(`would delete ${id}`); continue; }
    const r = await api("DELETE", `/v13/deployments/${id}`);
    console.log(`${r.status === 200 ? "deleted" : `NOT deleted (HTTP ${r.status})`} ${id}`);
  }
  console.log(`kept: newest ${keep} READY${protect.length ? ` + aliased ${protect[0]}` : ""}; ${ids.length} ${dryRun ? "candidate(s)" : "deletion(s)"}`);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const [cmd, ...rest] = process.argv.slice(2);
  const run = async () => {
    if (cmd === "check" && rest.length === 0) { const id = await checkedProject(); console.log(`Preview project ok: ${PREVIEW_PROJECT_NAME} (${id})`); return; }
    if (cmd === "assign" && rest.length === 1) return assign(rest[0]);
    if (cmd === "prune") {
      let keep = DEFAULT_KEEP, dryRun = false;
      for (let i = 0; i < rest.length; i++) {
        if (rest[i] === "--dry-run") dryRun = true;
        else if (rest[i] === "--keep" && /^[1-9]$/.test(rest[i + 1] ?? "")) keep = Number(rest[++i]);
        else throw new Error(`unknown option ${rest[i]}`);
      }
      return prune(keep, dryRun);
    }
    throw new Error("usage: preview-alias.mjs check | assign <deployment-url> | prune [--keep 1-9] [--dry-run]");
  };
  run().catch((e) => { console.error(`::error::${e.message}`); process.exitCode = 1; });
}
