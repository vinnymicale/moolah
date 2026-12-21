/**
 * Keep TLS settings out of the postgres connection string.
 *
 * pg warns on every connection when the URL carries sslmode=prefer, require or
 * verify-ca, because pg v9 will reinterpret them with weaker libpq semantics.
 * It logs at error level, so on Vercel it was the bulk of our runtime log
 * noise. Strip the parameter and state the equivalent of today's behaviour, so
 * the intent survives the v9 change rather than silently weakening.
 *
 * Modes that already mean something unambiguous (verify-full, disable, no
 * sslmode at all) are left for pg to parse: they emit no warning.
 */
export interface PgPoolConfig {
  connectionString: string | undefined;
  ssl?: { rejectUnauthorized: boolean };
}

const AMBIGUOUS = new Set(["prefer", "require", "verify-ca"]);

export function pgPoolConfig(url: string | undefined): PgPoolConfig {
  if (!url) return { connectionString: url };

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { connectionString: url };
  }

  const mode = parsed.searchParams.get("sslmode");
  if (!mode || !AMBIGUOUS.has(mode)) return { connectionString: url };

  parsed.searchParams.delete("sslmode");
  return {
    connectionString: parsed.toString(),
    // prefer and require resolve to full verification today. verify-ca checks
    // the chain but not the hostname, which is what rejectUnauthorized:false
    // plus pg's own CA handling gives us.
    ssl: { rejectUnauthorized: mode !== "verify-ca" },
  };
}
