import "dotenv/config";
import { execFileSync } from "node:child_process";
import { Client } from "pg";

const DB = "moolah_dbtest";

/**
 * Builds a throwaway database from the real migrations for the *.db.test.ts
 * suite. DATABASE_URL only supplies the server and role; the database named in
 * it is never read or written.
 */
export default async function setup() {
  const base = process.env.DATABASE_URL;
  if (!base) throw new Error("DATABASE_URL is not set");
  const admin = async (sql: string) => {
    const c = new Client({ connectionString: base });
    await c.connect();
    try {
      await c.query(sql);
    } finally {
      await c.end();
    }
  };
  const url = new URL(base);
  url.pathname = `/${DB}`;

  await admin(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`);
  await admin(`CREATE DATABASE "${DB}"`);
  process.env.DATABASE_URL = url.toString();
  execFileSync("npx", ["prisma", "migrate", "deploy"], { stdio: "pipe", env: process.env });

  return async () => {
    process.env.DATABASE_URL = base;
    await admin(`DROP DATABASE IF EXISTS "${DB}" WITH (FORCE)`);
  };
}
