#!/usr/bin/env node
// Read-only GitHub REST helper for agent sessions (local Windows and Claude Code Web).
//
//   node scripts/dev/gh-get.mjs repos/oyueo-mm/mju-lost-found/actions/runs?per_page=3 [--pick=field.path]
//
// GET only: there is no method argument and no request body, so
// .claude/settings.json can allow this script without allowing writes
// (a broad `gh api` allow rule would also allow POST/PUT/DELETE).
// Only paths under repos/oyueo-mm/ are accepted. The deny rules in
// .claude/settings.json still match the command text (environments,
// rulesets, collaborators, ...).
// Auth: `gh` when it is installed (cloud sessions), else `git credential fill`
// (local Git Credential Manager). The token is never printed.
import { execFileSync } from "node:child_process";

const [rawPath, pick] = process.argv.slice(2);
// Accept "repos/..." too: Git Bash rewrites a leading "/repos/..." into a Windows path.
const path = rawPath && !rawPath.startsWith("/") && !/^[A-Za-z]:/.test(rawPath) ? `/${rawPath}` : rawPath;
if (!path?.startsWith("/repos/oyueo-mm/") || /\s/.test(path)) {
  console.error("usage: node scripts/dev/gh-get.mjs repos/oyueo-mm/<repo>/... [--pick=field.path]");
  process.exit(2);
}

function hasGh() {
  try { execFileSync("gh", ["--version"], { stdio: "ignore" }); return true; } catch { return false; }
}

let text;
if (hasGh()) {
  try {
    text = execFileSync("gh", ["api", "--method", "GET", path.slice(1)], { encoding: "utf8", maxBuffer: 64 << 20 });
  } catch (error) {
    console.error(`gh api GET failed: ${String(error.stderr || error.message).slice(0, 300)}`);
    process.exit(1);
  }
} else {
  const cred = execFileSync("git", ["credential", "fill"], { input: "protocol=https\nhost=github.com\n\n" }).toString();
  const token = /^password=(.*)$/m.exec(cred)?.[1];
  if (!token) { console.error("no GitHub credential"); process.exit(1); }
  const res = await fetch(`https://api.github.com${path}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "repo-maintenance" },
  });
  text = (await res.text()).replaceAll(token, "***");
  if (!res.ok) { console.error(`HTTP ${res.status} ${text.slice(0, 300)}`); process.exit(1); }
}

if (pick?.startsWith("--pick=")) {
  const value = pick.slice(7).split(".").reduce((o, k) => (o == null ? o : o[k]), JSON.parse(text));
  console.log(typeof value === "string" ? value : JSON.stringify(value, null, 2));
} else {
  console.log(text);
}
