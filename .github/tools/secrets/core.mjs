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
 * Shape check for a pasted Vercel access token (no whitespace, no quotes, sane
 * length). It never echoes the value back. Returns a problem or null.
 */
export function tokenFormatProblem(token) {
  if (typeof token !== "string" || token.length === 0) return "no token was entered";
  if (/\s/.test(token)) return "the token contains whitespace (paste only the token)";
  if (!/^[A-Za-z0-9_-]{16,256}$/.test(token)) return "the token has unexpected characters or length (paste only the token, without quotes)";
  return null;
}

/**
 * A dashboard-issued token must be limited to THIS project. Vercel documents that a
 * project-scoped token is denied every request outside its project, including team- and
 * user-level resources (changelog "Project-scoped Tokens", per search results; not yet observed
 * here, so a wrong assumption makes this reject every token, never accept a broad one).
 * Vercel CLI 59.11.7 `tokens add` text: `vercel login` OAuth sessions cannot mint tokens, so the
 * owner creates it in the dashboard.
 * `probes` holds the HTTP status (and body) the token got for:
 *   project      GET /v9/projects/<id>?teamId=<team>      must be 200 with this id
 *   deployments  GET /v6/deployments?projectId=<id>        must be 200 (the workflow lists them)
 *   user         GET /v2/user                              must be DENIED (401/403/404)
 *   list         GET /v9/projects?teamId=<team>            DENIED, or 200 listing only this project
 *   cli          the pinned Vercel CLI ran `vercel api` with this token: true / false / null (not run)
 * Anything else (a network error = status null, an unexpected status) is inconclusive and
 * rejected: fail-closed, a token whose scope cannot be shown is never stored.
 */
export function checkTokenScope(probes, projectId) {
  const errors = [];
  const denied = (s) => s === 401 || s === 403 || s === 404;
  const { project, deployments, user, list, cli } = probes ?? {};
  if (project?.status !== 200 || project.body?.id !== projectId) errors.push(`token cannot read this project (HTTP ${project?.status ?? "error"})`);
  if (deployments?.status !== 200) errors.push(`token cannot list this project's deployments (HTTP ${deployments?.status ?? "error"})`);
  if (user?.status === 200) errors.push("token can read the account (/v2/user): it is NOT project-scoped (team or full-account token)");
  else if (!denied(user?.status)) errors.push(`account probe inconclusive (HTTP ${user?.status ?? "error"})`);
  if (list?.status === 200) {
    const other = (list.body?.projects ?? []).filter((p) => p.id !== projectId);
    if (other.length) errors.push(`token can see ${other.length} other project(s): it is NOT project-scoped`);
  } else if (!denied(list?.status)) errors.push(`project-list probe inconclusive (HTTP ${list?.status ?? "error"})`);
  if (cli === false) errors.push("the pinned Vercel CLI could not use this token (the deploy workflow runs the CLI)");
  else if (cli !== true) errors.push("the Vercel CLI check did not run");
  return errors;
}

/**
 * Reads one line from a TTY without echoing it (no characters, no asterisks), so a
 * pasted token never appears on screen, in scrollback or in shell history (it is not an
 * argument or an environment variable). Refuses a non-TTY stdin: piping would invite
 * `echo <token> | ...`, which lands in history. Ctrl+C / Ctrl+D reject with code ABORT.
 */
export function readHidden(prompt, { input = process.stdin, output = process.stdout } = {}) {
  return new Promise((resolveLine, reject) => {
    if (!input.isTTY || typeof input.setRawMode !== "function") {
      const e = new Error(`the token prompt needs an interactive terminal (stdin is not a TTY)${process.platform === "win32" ? ": run it from PowerShell or Windows Terminal (Git Bash/mintty: prefix the command with winpty)" : ""}`);
      e.code = "NOT_TTY";
      reject(e);
      return;
    }
    output.write(prompt);
    let value = "";
    const done = (err) => {
      input.removeListener("data", onData);
      input.setRawMode(false);
      input.pause();
      output.write("\n");
      if (err) reject(err); else resolveLine(value);
    };
    const onData = (chunk) => {
      for (const ch of chunk.toString("utf8")) {
        if (ch === "\r" || ch === "\n") return done();
        if (ch === "\u0003" || ch === "\u0004") { const e = new Error("cancelled"); e.code = "ABORT"; value = ""; return done(e); }
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else if (ch >= " ") value += ch;
      }
    };
    input.setRawMode(true);
    input.resume();
    input.on("data", onData);
  });
}

/**
 * Stores the secrets so that a failure never leaves the Environment worse off:
 * the DB URLs go first (same values as the local file, harmless to keep), the
 * Vercel token goes LAST. If anything fails the new token is deleted (when a
 * deleteToken is given), and the previous VERCEL_TOKEN (if any) was never overwritten.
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
    // A dashboard-issued token cannot be deleted by this tool (a project-scoped token has no
    // access to the account's token list): without deleteToken the caller tells the owner to revoke it.
    if (deleteToken) { try { await deleteToken(); tokenDeleted = true; } catch (e) { deleteError = e; } }
    return { ok: false, stored, error, tokenDeleted, deleteError, tokenSecretUncertain: uncertain };
  }
}
