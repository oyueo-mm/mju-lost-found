// Pure / injectable logic for register-preview-secrets.mjs (no network, no process.exit),
// so the dry-run checks and the partial-failure cleanup can be unit-tested.

export function refOf(supabaseUrl) { return new URL(supabaseUrl).hostname.split(".")[0]; }

/** Returns a list of problems with the local Preview env (empty = ok). */
export function checkPreviewEnv(preview, prodRef) {
  const errors = [];
  for (const k of ["DATABASE_URL", "DIRECT_URL", "NEXT_PUBLIC_SUPABASE_URL"]) if (!preview[k]) errors.push(`.env.preview.local has no ${k}`);
  if (errors.length) return errors;
  const previewRef = refOf(preview.NEXT_PUBLIC_SUPABASE_URL);
  if (prodRef && prodRef === previewRef) errors.push("Preview and Production Supabase refs are equal");
  for (const [k, port] of [["DATABASE_URL", "6543"], ["DIRECT_URL", "5432"]]) {
    const u = new URL(preview[k]);
    if (!u.hostname.endsWith(".pooler.supabase.com")) errors.push(`${k} is not a Supabase pooler URL`);
    if (u.username !== `postgres.${previewRef}`) errors.push(`${k} is not for the Preview project`);
    if (u.port !== port) errors.push(`${k} port is not ${port}`);
    if (prodRef && preview[k].includes(prodRef)) errors.push(`${k} mentions the Production project`);
  }
  return errors;
}

/** Returns a list of problems with the GitHub Environment variables (empty = ok). */
export function checkEnvVars(vars, project, previewRef) {
  const errors = [];
  if (vars.VERCEL_ORG_ID !== project.orgId || vars.VERCEL_PROJECT_ID !== project.projectId) errors.push("GitHub preview vars do not match .vercel/project.json");
  if (!vars.PREVIEW_SUPABASE_URL || refOf(vars.PREVIEW_SUPABASE_URL) !== previewRef) errors.push("GitHub preview PREVIEW_SUPABASE_URL is not the Preview project");
  return errors;
}

/**
 * A token created with projectId must not see other projects. `projects` is the
 * list the NEW token can read; null means the lookup failed. Fail-closed: if the
 * scope cannot be shown, the token is rejected (and the caller deletes it).
 */
export function checkTokenScope(projects, projectId) {
  if (projects === null) return ["could not verify the new token's scope (project lookup failed)"];
  const other = projects.filter((p) => p.id !== projectId);
  return other.length ? [`new Vercel token can see ${other.length} other project(s): it is not project-scoped`] : [];
}

/**
 * Stores the secrets so that a failure never leaves the Environment worse off:
 * the DB URLs go first (same values as the local file, harmless to keep), the
 * Vercel token goes LAST. If anything fails the new token is deleted, and the
 * previous VERCEL_TOKEN (if any) was never overwritten.
 * A failure of the token PUT itself is ambiguous (the request may have landed),
 * so it is reported as "uncertain": re-run the tool to make the state certain.
 */
export async function storeSecrets({ dbSecrets, tokenName, tokenValue, preflight, storeSecret, deleteToken }) {
  const stored = [];
  let uncertain = false;
  try {
    await preflight();
    for (const [name, value] of Object.entries(dbSecrets)) {
      await storeSecret(name, value);
      stored.push(name);
    }
    uncertain = true;
    await storeSecret(tokenName, tokenValue);
    uncertain = false;
    stored.push(tokenName);
    return { ok: true, stored };
  } catch (error) {
    let tokenDeleted = false, deleteError;
    try { await deleteToken(); tokenDeleted = true; } catch (e) { deleteError = e; }
    return { ok: false, stored, error, tokenDeleted, deleteError, tokenSecretUncertain: uncertain };
  }
}
