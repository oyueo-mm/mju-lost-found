// Vercel REST calls for the Production jobs in GitHub Actions, where the token is limited to ONE project.
//
// Why not the CLI there: `vercel rollback`, `promote`, `inspect` and `curl --deployment` look the account up first
// (GET /v2/user), which a project-scoped token is denied (vercelScope.mjs). These endpoints need only the project:
//   GET  /v13/deployments/{id or host}                       GET  /v6/deployments?projectId=&target=production
//   GET  /v4/aliases/{host}?projectId=
//   POST /v1/projects/{projectId}/rollback/{deploymentId}    POST /v10/projects/{projectId}/promote/{deploymentId}
// (https://vercel.com/docs/rest-api, read 2026-12-21). On the owner's PC (no VERCEL_TOKEN) the CLI path stays.
// The token is sent to api.vercel.com only and never printed; errors carry the method, a fixed name and the status.
import { PREVIOUS_LIVE_META } from "./releasePolicy.mjs";

const ID = /^dpl_[A-Za-z0-9]+$/;
const LIVE_HOST = "mju-find.vercel.app";
const HOST = /^[a-z0-9-]+\.vercel\.app$/;

/** @param {{ token: string, orgId: string, projectId: string, fetchFn?: typeof fetch }} opts */
export function vercelApi({ token, orgId, projectId, fetchFn = fetch }) {
  if (!token) throw new Error("VERCEL_TOKEN is missing");
  if (!/^team_[A-Za-z0-9]+$/.test(orgId ?? "") || !/^prj_[A-Za-z0-9]+$/.test(projectId ?? "")) throw new Error("linked Vercel team and project required");
  const call = async (name, method, path) => {
    const url = new URL(`https://api.vercel.com${path}`);
    url.searchParams.set("teamId", orgId);
    const res = await fetchFn(url, { method, headers: { Authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`Vercel API ${name}: HTTP ${res.status}`);
    return res.status === 204 ? null : res.json().catch(() => null);
  };
  const id = (v) => { if (!ID.test(v ?? "")) throw new Error("deployment id required"); return v; };
  /** Only what the policies need, and only for this project. */
  const pick = (d) => ({ id: d.id ?? d.uid, url: d.url ? `https://${d.url}` : null, target: d.target ?? null, state: d.readyState ?? d.state ?? null, createdAt: d.createdAt ?? d.created ?? null, gitSha: /^[0-9a-f]{40}$/.test(d.meta?.githubCommitSha ?? "") ? d.meta.githubCommitSha : null, previousLive: ID.test(d.meta?.[PREVIOUS_LIVE_META] ?? "") ? d.meta[PREVIOUS_LIVE_META] : null });
  return {
    async deployment(ref) {
      const key = ID.test(ref) ? ref : new URL(ref).host;
      if (!ID.test(key) && !HOST.test(key)) throw new Error("a dpl_ id or a *.vercel.app URL is required");
      const d = await call("deployment", "GET", `/v13/deployments/${key}`);
      if ((d.projectId ?? d.project?.id) !== projectId) throw new Error("the deployment belongs to another project");
      return pick(d);
    },
    async productionDeployments() {
      return ((await call("deployments", "GET", `/v6/deployments?projectId=${projectId}&target=production&limit=50`))?.deployments ?? []).map(pick);
    },
    /** The deployment the fixed Production address points at, also when the app itself does not answer. */
    async liveAlias() {
      const a = await call("alias", "GET", `/v4/aliases/${LIVE_HOST}?projectId=${projectId}`);
      if (a?.projectId !== projectId) throw new Error("the Production address belongs to another project");
      return id(a.deploymentId);
    },
    rollback: (to) => call("rollback", "POST", `/v1/projects/${projectId}/rollback/${id(to)}`),
    promote: (to) => call("promote", "POST", `/v10/projects/${projectId}/promote/${id(to)}`),
  };
}

/** The live deployment id: as the app says, else as Vercel says (the app may be down, which is when it is needed). */
export async function liveDeploymentId(api, { fetchFn = fetch } = {}) {
  const v = await fetchFn(`https://${LIVE_HOST}/api/version?t=${Date.now()}`, { cache: "no-store", signal: AbortSignal.timeout(20_000) }).then((r) => r.json()).catch(() => null);
  return ID.test(v?.deploymentId ?? "") ? v.deploymentId : api.liveAlias();
}

/** Waits until the fixed Production address is served by `id`. The query string avoids the 60 s edge cache. */
export async function waitForLive(id, { tries = 12, waitMs = 10_000, fetchFn = fetch } = {}) {
  let live = null;
  for (let i = 0; i < tries; i++) {
    if (i) await new Promise((r) => setTimeout(r, waitMs));
    live = await fetchFn(`https://mju-find.vercel.app/api/version?t=${Date.now()}`, { cache: "no-store", signal: AbortSignal.timeout(20_000) }).then((r) => r.json()).then((v) => v?.deploymentId ?? null).catch(() => null);
    if (live === id) return { ok: true, live };
  }
  return { ok: false, live };
}
