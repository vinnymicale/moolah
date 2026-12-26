/**
 * Seeds a demo user with categories, accounts, transactions, recurring
 * rules and balance snapshots so the UI is populated for local review.
 *
 *   npm run db:seed
 *
 * Idempotent: it wipes and recreates the demo user's data each run.
 */
import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { DEFAULT_CATEGORIES } from "../src/lib/default-categories";
import { hash } from "bcryptjs";
import { nameToEmail } from "../src/lib/user-setup";

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });
const prisma = new PrismaClient({ adapter });

// Always use a fixed throwaway email for the demo account so that running
// db:seed never touches a real user's data.
const DEMO_NAME = "Demo User";
// Sign-in looks the account up by the email derived from the typed name, so the
// seeded row has to carry that address rather than a decorative one, or a real
// (non-bypass) sign-in finds nothing. The password is a fixed throwaway for
// local review and the E2E suite; a real deployment never runs this seed.
const DEMO_EMAIL = nameToEmail(DEMO_NAME);
const DEMO_PASSWORD = "demodemo123";

// Work relative to a fixed "today" derived from the system clock.
const today = new Date();
const Y = today.getUTCFullYear();
const M = today.getUTCMonth();
const day = (d: number, monthOffset = 0) => new Date(Date.UTC(Y, M + monthOffset, d));

async function main() {
  console.log(`Seeding demo user (login email: ${DEMO_EMAIL}) …`);

  // ── Demo user ────────────────────────────────────────────────────────────
  const passwordHash = await hash(DEMO_PASSWORD, 12);
  const demoUser = await prisma.user.upsert({
    where: { email: DEMO_EMAIL },
    update: { name: DEMO_NAME, passwordHash, mustChangePassword: false },
    create: { email: DEMO_EMAIL, name: DEMO_NAME, passwordHash, mustChangePassword: false },
  });

  // ── Demo household ───────────────────────────────────────────────────────
  // All financial data hangs off the household, so the demo user needs one.
  // The member row is what getHouseholdContext resolves on sign-in.
  const existingMembership = await prisma.householdMember.findUnique({
    where: { userId: demoUser.id },
    select: { householdId: true },
  });
  const demoHousehold = existingMembership
    ? await prisma.household.update({
        where: { id: existingMembership.householdId },
        data: { name: "Demo Household" },
      })
    : await prisma.household.create({
        data: {
          name: "Demo Household",
          ownerId: demoUser.id,
          members: { create: { userId: demoUser.id, role: "OWNER" } },
        },
      });

  // ── Wipe existing demo financial data (keep the user and household) ──────
  await prisma.transaction.deleteMany({ where: { householdId: demoHousehold.id } });
  await prisma.recurringRule.deleteMany({ where: { householdId: demoHousehold.id } });
  await prisma.budget.deleteMany({ where: { householdId: demoHousehold.id } });
  await prisma.accountSnapshot.deleteMany({
    where: { account: { householdId: demoHousehold.id } },
  });
  await prisma.contribution.deleteMany({ where: { householdId: demoHousehold.id } });
  await prisma.contributionSchedule.deleteMany({ where: { householdId: demoHousehold.id } });
  await prisma.employerMatch.deleteMany({ where: { householdId: demoHousehold.id } });
  await prisma.retirementScenario.deleteMany({ where: { householdId: demoHousehold.id } });
  await prisma.retirementItem.deleteMany({ where: { householdId: demoHousehold.id } });
  await prisma.retirementAccountSettings.deleteMany({ where: { householdId: demoHousehold.id } });
  await prisma.retirementPerson.deleteMany({ where: { householdId: demoHousehold.id } });
  await prisma.retirementPlan.deleteMany({ where: { householdId: demoHousehold.id } });
  await prisma.financialAccount.deleteMany({ where: { householdId: demoHousehold.id } });
  await prisma.savingsGoal.deleteMany({ where: { householdId: demoHousehold.id } });
  await prisma.category.deleteMany({ where: { householdId: demoHousehold.id } });

  // ── Categories ───────────────────────────────────────────────────────────
  await prisma.category.createMany({
    data: DEFAULT_CATEGORIES.map((c) => ({ ...c, householdId: demoHousehold.id, isSystem: true })),
  });
  const categories = await prisma.category.findMany({ where: { householdId: demoHousehold.id } });
  const cat = (name: string) => categories.find((c) => c.name === name)!.id;

  // ── Accounts ─────────────────────────────────────────────────────────────
  const checking = await prisma.financialAccount.create({
    data: { householdId: demoHousehold.id, name: "Joint Checking", type: "CHECKING", institution: "Chase", currentBalance: 5240.5, isAsset: true, includeInCash: true, color: "#2563eb" },
  });
  const savings = await prisma.financialAccount.create({
    data: { householdId: demoHousehold.id, name: "Emergency Savings", type: "SAVINGS", institution: "Ally", currentBalance: 18400, isAsset: true, includeInCash: true, color: "#0891b2" },
  });
  const creditCard = await prisma.financialAccount.create({
    data: {
      householdId: demoHousehold.id, name: "Sapphire Card", type: "CREDIT_CARD", institution: "Chase",
      currentBalance: 1284.32, isAsset: false, includeInCash: false, color: "#dc2626",
      // Debt-payoff terms so the Debt page can build a plan.
      interestRate: 19.99, minimumPayment: 35, includeInDebtPlanner: true,
      // Statement / payment details (normally filled by Plaid) so the Accounts
      // page shows credit-utilisation, statement balance and the due date.
      creditLimit: 8000,
      lastStatementBalance: 1106.54,
      lastStatementDate: day(22, -1),
      lastPaymentAmount: 980,
      lastPaymentDate: day(18, -1),
      nextPaymentDueDate: day(18, 0),
      isOverdue: false,
    },
  });
  const retirement401k = await prisma.financialAccount.create({
    data: { householdId: demoHousehold.id, name: "401(k)", type: "RETIREMENT", institution: "Fidelity", currentBalance: 142500, isAsset: true, includeInCash: false, color: "#7c3aed" },
  });
  const rothIra = await prisma.financialAccount.create({
    data: { householdId: demoHousehold.id, name: "Roth IRA", type: "RETIREMENT", institution: "Vanguard", currentBalance: 38250, isAsset: true, includeInCash: false, color: "#9333ea" },
  });
  const car = await prisma.financialAccount.create({
    data: { householdId: demoHousehold.id, name: "Honda CR-V", type: "VEHICLE", currentBalance: 24800, isAsset: true, includeInCash: false, color: "#0d9488" },
  });

  // ── Recurring rules ──────────────────────────────────────────────────────
  // Rules are versioned; a seeded rule starts life with a single version
  // covering the whole series.
  const rule = (v: {
    accountId: string; categoryId: string | null; type: "INCOME" | "EXPENSE"; amount: number;
    description: string; frequency: "MONTHLY" | "BIWEEKLY" | "WEEKLY" | "YEARLY" | "DAILY";
    interval?: number; dayOfMonth?: number; startDate: Date;
  }) =>
    prisma.recurringRule.create({
      data: {
        householdId: demoHousehold.id,
        description: v.description,
        versions: {
          create: [{
            effectiveFrom: v.startDate,
            accountId: v.accountId,
            categoryId: v.categoryId,
            type: v.type,
            amount: v.amount,
            frequency: v.frequency,
            interval: v.interval ?? 1,
            dayOfMonth: v.dayOfMonth ?? null,
            startDate: v.startDate,
          }],
        },
      },
    });

  const rules = await Promise.all([
    rule({ accountId: checking.id, categoryId: cat("Salary"), type: "INCOME", amount: 2600, description: "Paycheck", frequency: "BIWEEKLY", interval: 1, startDate: day(2, -1) }),
    rule({ accountId: checking.id, categoryId: cat("Rent / Mortgage"), type: "EXPENSE", amount: 2150, description: "Mortgage", frequency: "MONTHLY", dayOfMonth: 1, startDate: day(1, -2) }),
    rule({ accountId: checking.id, categoryId: cat("Utilities"), type: "EXPENSE", amount: 180, description: "Electric & Gas", frequency: "MONTHLY", dayOfMonth: 12, startDate: day(12, -2) }),
    rule({ accountId: creditCard.id, categoryId: cat("Subscriptions"), type: "EXPENSE", amount: 15.99, description: "Netflix", frequency: "MONTHLY", dayOfMonth: 8, startDate: day(8, -3) }),
    rule({ accountId: creditCard.id, categoryId: cat("Subscriptions"), type: "EXPENSE", amount: 10.99, description: "Spotify", frequency: "MONTHLY", dayOfMonth: 20, startDate: day(20, -3) }),
    rule({ accountId: checking.id, categoryId: cat("Savings / Investing"), type: "EXPENSE", amount: 500, description: "Auto-transfer to savings", frequency: "MONTHLY", dayOfMonth: 5, startDate: day(5, -3) }),
  ]);

  // ── Concrete transactions for the current month ──────────────────────────
  const tx = (
    d: number, type: "INCOME" | "EXPENSE", amount: number, description: string,
    catName: string, accountId: string, cleared = true, recurringRuleId: string | null = null,
  ) => ({
    householdId: demoHousehold.id,
    accountId,
    categoryId: cat(catName),
        type, amount, description, cleared,
    date: day(d),
    // Link realized occurrences to their rule so the calendar shows them once
    // (as paid) instead of also projecting the rule on the same day.
    recurringRuleId,
  });

  // Rule ids by creation order above, for linking realized occurrences.
  const [rulePaycheck, ruleMortgage, ruleElectric, ruleNetflix, ruleSpotify, ruleSavings] =
    rules.map((r) => r.id);

  await prisma.transaction.createMany({
    data: [
      // Recurring occurrences are linked to their rule (last arg) so the
      // calendar renders them once instead of also projecting the rule.
      tx(1, "EXPENSE", 2150, "Mortgage", "Rent / Mortgage", checking.id, true, ruleMortgage),
      tx(3, "EXPENSE", 86.42, "Costco run", "Groceries", creditCard.id),
      tx(4, "EXPENSE", 54.18, "Dinner – Tavola", "Dining Out", creditCard.id),
      tx(5, "EXPENSE", 500, "Auto-transfer to savings", "Savings / Investing", checking.id, true, ruleSavings),
      tx(6, "EXPENSE", 42.3, "Shell gas", "Gas / Fuel", creditCard.id),
      tx(8, "EXPENSE", 15.99, "Netflix", "Subscriptions", creditCard.id, true, ruleNetflix),
      tx(9, "EXPENSE", 121.74, "Whole Foods", "Groceries", creditCard.id),
      tx(11, "EXPENSE", 64.0, "Pharmacy", "Health", creditCard.id),
      tx(12, "EXPENSE", 180, "Electric & Gas", "Utilities", checking.id, true, ruleElectric),
      // Upcoming / expected items this month. Paydays land on the rule's
      // biweekly cadence (13th & 27th) and are linked so they aren't doubled.
      tx(13, "INCOME", 2600, "Paycheck", "Salary", checking.id, false, rulePaycheck),
      tx(27, "INCOME", 2600, "Paycheck", "Salary", checking.id, false, rulePaycheck),
      tx(20, "EXPENSE", 10.99, "Spotify", "Subscriptions", creditCard.id, false, ruleSpotify),
      tx(22, "EXPENSE", 95.0, "Date night", "Dining Out", creditCard.id, false),
    ],
  });

  // Some last-month history so trends/charts have data. The recurring ones are
  // linked to their rule so last month's calendar de-dupes too.
  await prisma.transaction.createMany({
    data: [
      tx(2, "INCOME", 2600, "Paycheck", "Salary", checking.id, true, rulePaycheck),
      tx(16, "INCOME", 2600, "Paycheck", "Salary", checking.id, true, rulePaycheck),
      tx(1, "EXPENSE", 2150, "Mortgage", "Rent / Mortgage", checking.id, true, ruleMortgage),
      tx(7, "EXPENSE", 410.55, "Groceries (month)", "Groceries", creditCard.id),
      tx(14, "EXPENSE", 220.0, "Dining (month)", "Dining Out", creditCard.id),
      tx(18, "EXPENSE", 175.25, "Utilities", "Utilities", checking.id),
      tx(21, "EXPENSE", 60.0, "Gas", "Gas / Fuel", creditCard.id),
    ].map((t) => ({ ...t, date: day(t.date.getUTCDate(), -1) })),
  });

  // Six earlier months, because the retirement page only suggests a spending
  // figure once there are six full ones. Each everyday merchant appears twice at
  // most, and nowhere else in the seed, or the Recurring page suggests a rule for it.
  await prisma.transaction.createMany({
    data: [2, 3, 4, 5, 6, 7].flatMap((k) =>
      [
        tx(2, "INCOME", 2600, "Paycheck", "Salary", checking.id, true, rulePaycheck),
        tx(16, "INCOME", 2600, "Paycheck", "Salary", checking.id, true, rulePaycheck),
        tx(1, "EXPENSE", 2150, "Mortgage", "Rent / Mortgage", checking.id, true, ruleMortgage),
        tx(5, "EXPENSE", 500, "Auto-transfer to savings", "Savings / Investing", checking.id, true, ruleSavings),
        tx(7, "EXPENSE", 380 + k * 15, ["Trader Joe's", "Kroger", "Aldi"][k % 3], "Groceries", creditCard.id),
        tx(11, "EXPENSE", 40 + k * 6, ["Dentist", "Eye exam", "Urgent care"][k % 3], "Health", creditCard.id),
        tx(12, "EXPENSE", 180, "Electric & Gas", "Utilities", checking.id, true, ruleElectric),
        tx(14, "EXPENSE", 250 - k * 10, ["Brunch", "Thai takeout", "Pizza night"][k % 3], "Dining Out", creditCard.id),
        tx(21, "EXPENSE", 55 + k * 2, ["Exxon", "Chevron", "Sunoco"][k % 3], "Gas / Fuel", creditCard.id),
      ].map((t) => ({ ...t, date: day(t.date.getUTCDate(), -k) })),
    ),
  });

  // A repeating charge the user never turned into a rule - the Recurring page's
  // detector (getRecurringSuggestions) spots it and suggests creating a rule.
  await prisma.transaction.createMany({
    data: [1, 2, 3, 4].map((k) => ({
      householdId: demoHousehold.id,
      accountId: creditCard.id,
      categoryId: cat("Personal Care"),
            type: "EXPENSE" as const,
      amount: 24.99,
      description: "Planet Fitness",
      cleared: true,
      date: day(15, -k),
      recurringRuleId: null,
    })),
  });

  // ── Budgets for the current month ────────────────────────────────────────
  const monthStart = new Date(Date.UTC(Y, M, 1));
  await prisma.budget.createMany({
    data: [
      { householdId: demoHousehold.id, categoryId: cat("Groceries"), month: monthStart, limit: 700 },
      { householdId: demoHousehold.id, categoryId: cat("Dining Out"), month: monthStart, limit: 300 },
      { householdId: demoHousehold.id, categoryId: cat("Gas / Fuel"), month: monthStart, limit: 200 },
      { householdId: demoHousehold.id, categoryId: cat("Entertainment"), month: monthStart, limit: 150 },
    ],
  });

  // ── Net-worth snapshots (last 18 months) for trend charts ────────────────
  // The window matches the 18 months of retirement contributions seeded below.
  // Growth attribution looks back 12 months and derives market return from
  // (endBalance - startBalance) - contributions, so a shorter snapshot history
  // would leave it with a zero starting balance and report the entire account
  // balance as market return.
  const snapshotAccounts: Array<[string, number]> = [
    [retirement401k.id, 142500],
    [rothIra.id, 38250],
    [car.id, 24800],
    [savings.id, 18400],
  ];
  for (const [accountId, current] of snapshotAccounts) {
    for (let i = 18; i >= 0; i--) {
      // Drift older values down so the net-worth line trends upward. The
      // retirement rate is tuned so a year of drift is a bit more than the
      // $12,000 contributed over the same span, leaving a believable market
      // return rather than an implausible one.
      const drift = accountId === car.id ? 1 + i * 0.006 : 1 - i * 0.011;
      await prisma.accountSnapshot.create({
        data: { accountId, date: day(1, -i), balance: Math.round(current * drift * 100) / 100 },
      });
    }
  }

  // ── Savings goals ────────────────────────────────────────────────────────
  await prisma.savingsGoal.createMany({
    data: [
      { householdId: demoHousehold.id, name: "Emergency fund", targetAmount: 15000, currentAmount: 9200, color: "#16a34a", icon: "shield" },
      { householdId: demoHousehold.id, name: "Hawaii vacation", targetAmount: 6000, currentAmount: 2400, color: "#0891b2", icon: "plane", targetDate: new Date(Date.UTC(Y, 11, 1)) },
      { householdId: demoHousehold.id, name: "New car fund", targetAmount: 25000, currentAmount: 8500, color: "#7c3aed", icon: "car" },
      { householdId: demoHousehold.id, name: "House down payment", targetAmount: 60000, currentAmount: 18000, color: "#2563eb", icon: "home" },
    ],
  });

  // ── Retirement plan ──────────────────────────────────────────────────────
  // completedAt is set so the demo lands on the populated page instead of the
  // setup wizard, and convertedAt and reviewedAt so it isn't treated as an old
  // plan. Demo User's salary matches the $2,600 biweekly paycheck above
  // ($2,600 * 26 = $67,600/yr). Everything else rides the schema defaults.
  await prisma.retirementPlan.create({
    data: {
      householdId: demoHousehold.id, birthYear: Y - 35, currentAnnualSalary: 67600,
      annualSpending: 60000, filingStatus: "MARRIED_JOINT",
      completedAt: day(1), convertedAt: day(1), reviewedAt: day(1),
    },
  });
  const demoPerson = await prisma.retirementPerson.create({
    data: {
      householdId: demoHousehold.id, userId: demoUser.id, name: DEMO_NAME, sortOrder: 0,
      birthYear: Y - 35, salary: 67600, ssMonthlyAtFra: 2100,
    },
  });
  const alex = await prisma.retirementPerson.create({
    data: {
      householdId: demoHousehold.id, name: "Alex", sortOrder: 1,
      birthYear: Y - 33, salary: 58000, ssMonthlyAtFra: 1900,
    },
  });
  await prisma.retirementAccountSettings.createMany({
    data: [
      { householdId: demoHousehold.id, financialAccountId: retirement401k.id, personId: demoPerson.id, included: true, kind: "K401" },
      { householdId: demoHousehold.id, financialAccountId: rothIra.id, personId: alex.id, included: true, kind: "ROTH_IRA", rothContributions: 27000 },
    ],
  });

  // Monthly deferral schedules feeding the two retirement accounts. Both start
  // well before the 18-month contribution history below and stay open-ended:
  // the plan counts only money still going in, so a schedule that has already
  // ended would push the retirement year back.
  //
  // Growth attribution (which looks back 12 months) reports a gap for any month
  // a schedule expected money and none was recorded. The contribution history
  // below runs through the current month, so attribution is clean on a fresh
  // seed and picks up one gap month for each month that elapses afterward.
  const schedule401k = await prisma.contributionSchedule.create({
    data: { householdId: demoHousehold.id, financialAccountId: retirement401k.id, amount: 550, source: "EMPLOYEE_PRETAX", frequency: "MONTHLY", dayOfMonth: 1, startDate: day(1, -19) },
  });
  const scheduleRoth = await prisma.contributionSchedule.create({
    data: { householdId: demoHousehold.id, financialAccountId: rothIra.id, amount: 450, source: "EMPLOYEE_ROTH", frequency: "MONTHLY", dayOfMonth: 5, startDate: day(5, -19) },
  });

  // ~18 months of backdated contributions matching the schedules above, one
  // per expected month, each linked via scheduleId so reconciliation finds no
  // gaps and growth attribution reports confident: true.
  await prisma.contribution.createMany({
    data: Array.from({ length: 18 }, (_, i) => -18 + i + 1).flatMap((monthOffset) => [
      { householdId: demoHousehold.id, financialAccountId: retirement401k.id, date: day(1, monthOffset), amount: 550, source: "EMPLOYEE_PRETAX" as const, scheduleId: schedule401k.id },
      { householdId: demoHousehold.id, financialAccountId: rothIra.id, date: day(5, monthOffset), amount: 450, source: "EMPLOYEE_ROTH" as const, scheduleId: scheduleRoth.id },
    ]),
  });

  // Employer match on the 401k: 100% of the first 3% of salary, then 50% of
  // the next 2%.
  await prisma.employerMatch.create({
    data: {
      householdId: demoHousehold.id, financialAccountId: retirement401k.id,
      tiers: [{ matchPercent: 100, upToPercentOfSalary: 3 }, { matchPercent: 50, upToPercentOfSalary: 2 }],
    },
  });

  await prisma.retirementItem.create({
    data: {
      householdId: demoHousehold.id, personId: alex.id, name: "Pension", kind: "income", annualAmount: 6000,
      start: { type: "age", age: 65 }, end: { type: "never" }, inflationLinked: false,
    },
  });

  await prisma.retirementScenario.createMany({
    data: [
      { householdId: demoHousehold.id, createdById: demoUser.id, name: "Save $500 more a month", overrides: { extraMonthlySavings: 500 } },
      { householdId: demoHousehold.id, createdById: demoUser.id, name: "Spend $5,000 less a year", overrides: { annualSpending: 55000 } },
    ],
  });

  console.log("✓ Seed complete.");
  console.log(`  Sign in with dev login as: ${DEMO_EMAIL}`);
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (e) => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });
