/**
 * Backup round-trip check against a real, migrated schema.
 *
 * The unit suite mocks pg and asserts on SQL text, which means a renamed column
 * can't fail it - that's exactly how a broken export shipped once. This runs the
 * real exporter and importer over two throwaway databases built from the actual
 * migrations, then asserts that users, roles, capability overrides, rules, and
 * dates survived the trip.
 *
 * Needs DATABASE_URL pointing at a Postgres the current role may CREATE DATABASE
 * on. Creates and drops its own databases; never touches the one in the URL.
 *
 * Usage:  npx tsx scripts/verify-backup-roundtrip.ts
 */
import "dotenv/config";
// A server in UTC hides timezone bugs in the dump, so run as if it weren't.
process.env.TZ = process.env.BACKUP_CHECK_TZ ?? "America/New_York";
import { execFileSync } from "node:child_process";
import { Client } from "pg";
import { exportAllData, importAllData } from "../src/lib/backup";

const SOURCE_DB = "backup_roundtrip_src";
const TARGET_DB = "backup_roundtrip_dst";

function urlFor(db: string): string {
  const base = process.env.DATABASE_URL;
  if (!base) throw new Error("DATABASE_URL is not set");
  const u = new URL(base);
  u.pathname = `/${db}`;
  return u.toString();
}

async function admin<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

async function recreate(db: string) {
  await admin(async (c) => {
    await c.query(`DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`);
    await c.query(`CREATE DATABASE "${db}"`);
  });
  execFileSync("npx", ["prisma", "migrate", "deploy"], {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: urlFor(db) },
  });
}

// One household, one member per role, with a granted and a denied override so a
// restore that drops the arrays is caught rather than silently passing.
const FIXTURE = `
INSERT INTO "User" (id, name, email, "passwordHash", "mustChangePassword")
VALUES
  ('u_own','Owner','owner@local','hash-own',false),
  ('u_adm','Admin','admin@local','hash-adm',false),
  ('u_mem','Member','member@local','hash-mem',true),
  ('u_vwr','Viewer','viewer@local','hash-vwr',false);

INSERT INTO "Household" (id, name, "ownerId", "plaidClientId", "plaidSecret", "plaidEnv")
VALUES ('hh_1','Test House','u_own','enc:pcid','enc:psec','production');

INSERT INTO "HouseholdMember" (id, "householdId", "userId", role, capabilities, "deniedCapabilities")
VALUES
  ('hm_own','hh_1','u_own','OWNER',  '{}', '{}'),
  ('hm_adm','hh_1','u_adm','ADMIN',  '{}', '{}'),
  ('hm_mem','hh_1','u_mem','MEMBER', '{MANAGE_RULES}', '{VIEW_RETIREMENT}'),
  ('hm_vwr','hh_1','u_vwr','VIEWER', '{}', '{VIEW_DEBT}');

INSERT INTO "Category" (id, "householdId", name, kind, aliases)
VALUES ('cat_1','hh_1','Groceries','EXPENSE','{Supermarket,"Food, other"}');

INSERT INTO "Rule" (id, "householdId", priority, conditions, actions, "updatedAt")
VALUES ('rule_1','hh_1',0,
  '[{"type":"descriptionContains","value":"shop"}]',
  '[{"type":"setCategory","categoryId":"cat_1"}]', '2026-01-15 12:30:00');

INSERT INTO "Budget" (id, "householdId", "categoryId", month, "limit")
VALUES ('bud_1','hh_1','cat_1','2026-07-01 00:00:00',400);

INSERT INTO "Transaction" (id, "householdId", type, amount, date, description, "updatedAt")
VALUES
  ('txn_w','hh_1','EXPENSE',12.34,'2026-01-15 00:00:00','Winter shop', now()),
  ('txn_s','hh_1','EXPENSE',56.78,'2026-07-15 00:00:00','Summer shop', now()),
  ('txn_r','hh_1','EXPENSE',-20.00,'2026-07-16 00:00:00','Refund', now());

INSERT INTO "FinancialAccount" (id, "householdId", name, type, "updatedAt")
VALUES ('acc_1','hh_1','Checking','CHECKING', now());
INSERT INTO "Reconciliation" (id, "householdId", "accountId", "startDate", "statementDate", "openingBalance", "closingBalance")
VALUES ('rec_1','hh_1','acc_1','2026-07-01 00:00:00','2026-07-31 00:00:00',100,43.22);
UPDATE "Transaction" SET "accountId" = 'acc_1', "reconciliationId" = 'rec_1' WHERE id = 'txn_s';
INSERT INTO "SavedFilter" (id, "userId", name, filter) VALUES ('sf_1','u_mem','Rides','{"search":"uber","cats":["cat_1"]}');

INSERT INTO "RetirementPlan" (id, "householdId", "birthYear", "annualSpending", "ssCutPercent", "partnerCoverage",
  "completedAt", "convertedAt", "updatedAt")
VALUES ('rp_1','hh_1',NULL,61500.50,22,false,'2026-07-01 08:00:00','2026-07-02 09:30:00', now());
INSERT INTO "RetirementPerson" (id, "householdId", "userId", name, "birthYear", "retireAge", salary, "ssMonthlyAtFra",
  "ssStopWorkAge", "ssStopWorkMonthly", "updatedAt")
VALUES
  ('per_1','hh_1','u_own','Owner',1990,62,100000,2100.25,55,1650.75, now()),
  ('per_2','hh_1',NULL,'Partner',1988,65,0,0,NULL,NULL, now());
INSERT INTO "RetirementAccountSettings" (id, "householdId", "financialAccountId", "personId", included, kind,
  "isRoth", governmental, "rothContributions", "updatedAt")
VALUES ('ras_1','hh_1','acc_1','per_1',true,'K457B',true,false,1234.56, now());
INSERT INTO "RetirementItem" (id, "householdId", "personId", name, kind, "annualAmount", start, "end",
  "inflationLinked", "affectsSavings", "updatedAt")
VALUES ('ri_1','hh_1','per_2','Pension','income',12000,'{"type":"age","age":65}','{"type":"never"}',false,true, now());
INSERT INTO "RetirementScenario" (id, "householdId", name, overrides, "createdById", "updatedAt")
VALUES ('rs_1','hh_1','Retire early','{"people":{"per_1":{"retireAge":58}},"annualSpending":50000}','u_mem', now());
`;

// What must come back byte-identical after the round-trip.
const CHECKS: { label: string; sql: string }[] = [
  {
    label: "users",
    sql: `SELECT id, name, email, "passwordHash", "mustChangePassword" FROM "User" ORDER BY id`,
  },
  {
    label: "household",
    sql: `SELECT id, name, "ownerId", "plaidClientId", "plaidSecret", "plaidEnv"
          FROM "Household" ORDER BY id`,
  },
  {
    label: "members",
    sql: `SELECT "userId", role, capabilities, "deniedCapabilities"
          FROM "HouseholdMember" ORDER BY "userId"`,
  },
  {
    label: "rules",
    sql: `SELECT id, conditions, actions, jsonb_typeof(conditions) AS shape, "updatedAt"::text FROM "Rule"`,
  },
  // Cast to text so the check compares what is stored, not what pg parses.
  { label: "budgets", sql: `SELECT id, month::text, "limit" FROM "Budget"` },
  { label: "transactions", sql: `SELECT id, amount, date::text, "reconciliationId" FROM "Transaction" ORDER BY id` },
  { label: "categories", sql: `SELECT id, name, aliases FROM "Category"` },
  {
    label: "reconciliations",
    sql: `SELECT id, "accountId", "startDate"::text, "statementDate"::text, "openingBalance", "closingBalance"
          FROM "Reconciliation"`,
  },
  { label: "saved filters", sql: `SELECT id, "userId", name, filter FROM "SavedFilter"` },
  {
    label: "retirement plan",
    sql: `SELECT id, "birthYear", "annualSpending", "ssCutPercent", "partnerCoverage", "completedAt"::text,
          "convertedAt"::text, "reviewedAt"::text FROM "RetirementPlan"`,
  },
  {
    label: "retirement people",
    sql: `SELECT id, "userId", name, "birthYear", "retireAge", salary, "ssMonthlyAtFra", "ssStopWorkAge",
          "ssStopWorkMonthly", "claimAge", "healthcarePre65" FROM "RetirementPerson" ORDER BY id`,
  },
  {
    label: "retirement accounts",
    sql: `SELECT id, "financialAccountId", "personId", included, kind, "isRoth", governmental, "rothContributions"
          FROM "RetirementAccountSettings"`,
  },
  {
    label: "retirement items",
    sql: `SELECT id, "personId", name, kind, "annualAmount", start, "end", "inflationLinked", "affectsSavings"
          FROM "RetirementItem"`,
  },
  {
    label: "retirement scenarios",
    sql: `SELECT id, name, overrides, "createdById" FROM "RetirementScenario"`,
  },
];

async function snapshot(db: string): Promise<Record<string, string>> {
  const c = new Client({ connectionString: urlFor(db) });
  await c.connect();
  try {
    const out: Record<string, string> = {};
    for (const { label, sql } of CHECKS) {
      const { rows } = await c.query(sql);
      out[label] = JSON.stringify(rows);
    }
    return out;
  } finally {
    await c.end();
  }
}

async function main() {
  console.log(`Building ${SOURCE_DB} and ${TARGET_DB} from migrations...`);
  await recreate(SOURCE_DB);
  await recreate(TARGET_DB);

  const src = new Client({ connectionString: urlFor(SOURCE_DB) });
  await src.connect();
  try {
    await src.query(FIXTURE);
  } finally {
    await src.end();
  }

  const before = await snapshot(SOURCE_DB);

  console.log("Exporting...");
  const payload = await exportAllData(urlFor(SOURCE_DB));
  const rows = payload.tables.reduce((s, t) => s + t.rows.length, 0);
  console.log(`  ${rows} rows across ${payload.tables.length} tables`);

  // The export must carry every user, not a subset: a restore from a partial
  // file would come up with a household missing members.
  const users = payload.tables.find((t) => t.table === "User");
  if (!users || users.rows.length !== 4) {
    throw new Error(`export dropped users: expected 4, got ${users?.rows.length ?? 0}`);
  }
  const members = payload.tables.find((t) => t.table === "HouseholdMember");
  if (!members || members.rows.length !== 4) {
    throw new Error(`export dropped members: expected 4, got ${members?.rows.length ?? 0}`);
  }

  console.log("Restoring into a separate database...");
  const result = await importAllData(payload, urlFor(TARGET_DB), { force: true });
  console.log(`  imported ${result.imported} rows across ${result.tables} tables`);

  const after = await snapshot(TARGET_DB);

  let failed = false;
  for (const { label } of CHECKS) {
    if (before[label] === after[label]) {
      console.log(`  OK    ${label}`);
    } else {
      failed = true;
      console.error(`  FAIL  ${label}`);
      console.error(`    before: ${before[label]}`);
      console.error(`    after:  ${after[label]}`);
    }
  }

  await admin(async (c) => {
    await c.query(`DROP DATABASE IF EXISTS "${SOURCE_DB}" WITH (FORCE)`);
    await c.query(`DROP DATABASE IF EXISTS "${TARGET_DB}" WITH (FORCE)`);
  });

  if (failed) throw new Error("backup round-trip lost data");
  console.log("\nBackup round-trip preserved everything checked.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
