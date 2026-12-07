#!/usr/bin/env node
// Read-only GitHub REST helper for local agent sessions (Windows/Git Credential Manager).
//
//   node scripts/dev/gh-get.mjs /repos/oyueo-mm/mju-lost-found/actions/runs?per_page=3 [--jq-ish=a.b.c]
//
// Only GET is possible: there is no method argument and no request body, so
// .claude/settings.local.json can allow this script without allowing writes.
// The token comes from `git credential fill` and is never printed. Cloud
// sessions use `gh api` instead.
import { execFileSync } from "node:child_process";

const [path, pick] = process.argv.slice(2);
if (!path?.startsWith("/")) {
  console.error("usage: node scripts/dev/gh-get.mjs /api/path [--pick=field.path]");
  process.exit(2);
}
const cred = execFileSync("git", ["credential", "fill"], { input: "protocol=https\nhost=github.com\n\n" }).toString();
const token = /^password=(.*)$/m.exec(cred)?.[1];
if (!token) { console.error("no GitHub credential"); process.exit(1); }

const res = await fetch(`https://api.github.com${path}`, {
  headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "repo-maintenance" },
});
const text = (await res.text()).replaceAll(token, "***");
if (!res.ok) { console.error(`HTTP ${res.status} ${text.slice(0, 300)}`); process.exit(1); }
if (pick?.startsWith("--pick=")) {
  const value = pick.slice(7).split(".").reduce((o, k) => (o == null ? o : o[k]), JSON.parse(text));
  console.log(typeof value === "string" ? value : JSON.stringify(value, null, 2));
} else {
  console.log(text);
}
