// Which team flag the deploy scripts pass to the Vercel CLI.
//
// Interactive (owner's `vercel login`): the CLI remembers a default team that
// can differ from the linked project, so `--scope <linked orgId>` pins it
// (fix 1f028c6).
//
// Token from the environment (VERCEL_TOKEN, the GitHub Actions jobs): the CLI
// already ignores the remembered team when a token is given
// (vercel 59.11.7 dist/index.js: `--token` / VERCEL_TOKEN -> `delete
// client.config.currentTeam`), and the team comes from the link
// (VERCEL_ORG_ID + VERCEL_PROJECT_ID, or .vercel/project.json). There
// `--scope` only adds a GET /v2/user before any command runs, and a
// project-scoped token is denied every user-level resource: the CLI stops with
// "Not able to load user because of unexpected error: User not found. (404)"
// (first CI Preview, run 48538935293). Without `--scope`, `vercel deploy` takes
// the path the CLI keeps for project-scoped tokens (vercel/vercel#16999,
// in vercel >= 56.3.1: the owner lookup may be refused and the API infers the
// team from the token).
//
// So the scope is pinned only when no token comes from the environment; the
// token is never widened to make the user lookup pass.
//
// `vercel curl "/" --deployment <url>` resolves the account (getScope ->
// /v2/user) even without --scope; the full-URL form `vercel curl
// "https://<deployment>/path"` looks the deployment and its project up
// instead (bypass token from project.protectionBypass), so callers use that.
export function vercelScopeArgs(env, orgId) {
  if (!/^team_[A-Za-z0-9]+$/.test(orgId ?? "")) throw new Error("Valid linked Vercel team required");
  return env.VERCEL_TOKEN ? [] : ["--scope", orgId];
}
