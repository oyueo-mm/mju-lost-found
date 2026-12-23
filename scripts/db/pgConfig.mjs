// pg connection settings for operational scripts -- the SAME rule the app uses
// (src/lib/db/tls.ts): Supabase hosts always get TLS with Supabase's root CA
// and host-name verification (sslmode-style URL parameters cannot weaken it),
// local databases stay plain, anything else is passed through unchanged.
// Without this, pg's default is NO TLS: the connection would be plaintext
// today and refused once Supabase "Enforce SSL" is on.
//
//   import { pgConfig, libpqTlsEnv } from "../db/pgConfig.mjs";
//   new Client(pgConfig(process.env.DIRECT_URL, { connectionTimeoutMillis: 15000 }))
//   const { dsn, env } = libpqConnection(url);
//   spawn("pg_dump", [dsn, ...], { env: { ...process.env, ...env } })   // never the URL itself: see libpqConnection
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const { pgPoolSettings, isSupabaseHost } = await createJiti(import.meta.url).import("../../src/lib/db/tls.ts");

export const SUPABASE_CA_FILE = fileURLToPath(new URL("../../certs/supabase-prod-ca-2021.crt", import.meta.url));

/** pg Client/Pool options: `extra` (timeouts, ...) plus the TLS rule; the rule always wins. */
export function pgConfig(connectionString, extra = {}) {
  return { ...extra, ...pgPoolSettings(connectionString) };
}

/** Environment for libpq tools (pg_dump, pg_restore, psql): verify-full against the Supabase CA for Supabase hosts, nothing otherwise. */
export function libpqTlsEnv(connectionString) {
  let host;
  try { host = new URL(connectionString).hostname; } catch { return {}; }
  return isSupabaseHost(host) ? { PGSSLMODE: "verify-full", PGSSLROOTCERT: SUPABASE_CA_FILE } : {};
}

/**
 * Connection for libpq tools without the password on the command line, which other processes of the machine can list:
 * `dsn` is the URL minus its password (safe as an argument), `env` is the TLS rule plus the password as PGPASSWORD.
 * Everything else of the URL is passed on unchanged. Errors never contain the URL.
 */
export function libpqConnection(connectionString) {
  let url, password;
  try { url = new URL(connectionString); password = decodeURIComponent(url.password); } catch { throw new Error("the database URL is not valid"); }
  // libpq also accepts secrets as URL parameters. We never write them that way: refuse instead of leaking them.
  for (const key of url.searchParams.keys()) if (/password/i.test(key)) throw new Error("the database URL has a password parameter; put the password before the host");
  url.password = "";
  return { dsn: url.href, env: { ...libpqTlsEnv(connectionString), ...(password ? { PGPASSWORD: password } : {}) } };
}
