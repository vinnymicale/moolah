// Turns a plan saved before people existed into one person. This runs on load
// rather than in a migration because restoring an old backup brings back a plan
// with no people.

import { prisma } from "@/lib/prisma";
import { toNumber } from "@/lib/money";
import { loadSpendingTxns } from "@/lib/queries/retirement-spending";
import { defaultIncluded, defaultKind } from "./account-kinds";
import { suggestSpending, totalFor } from "./spending";

/** Creates the household's first person from its old plan. Safe to call on every load. */
export async function ensurePeople(householdId: string, todayISO: string): Promise<void> {
  const unconverted = {
    householdId,
    completedAt: { not: null },
    convertedAt: null,
    birthYear: { not: null },
  };
  if ((await prisma.retirementPlan.count({ where: unconverted })) === 0) return;
  const spentPerYear = await yearlySpending(householdId, todayISO);

  await prisma.$transaction(async (tx) => {
    // The row lock makes a simultaneous load wait here, then match nothing.
    const claimed = await tx.retirementPlan.updateMany({ where: unconverted, data: { convertedAt: new Date() } });
    if (claimed.count !== 1) return;

    const plan = await tx.retirementPlan.findUniqueOrThrow({
      where: { householdId },
      include: { household: { select: { owner: { select: { id: true, name: true, retirementPerson: { select: { id: true } } } } } } },
    });
    if (plan.annualSpending === null) {
      const fromSalary = (toNumber(plan.currentAnnualSalary) * toNumber(plan.incomeReplacementRatio)) / 100;
      await tx.retirementPlan.update({ where: { householdId }, data: { annualSpending: spentPerYear || fromSalary } });
    }

    if (plan.birthYear === null || (await tx.retirementPerson.count({ where: { householdId } })) > 0) return;
    const { owner } = plan.household;
    const person = await tx.retirementPerson.create({
      data: {
        householdId,
        // A login can label only one person, and an owner can have several households.
        userId: owner.retirementPerson ? null : owner.id,
        name: owner.name?.trim() || "Person 1",
        birthYear: plan.birthYear,
        retireAge: plan.targetRetirementAge,
        salary: plan.currentAnnualSalary,
        salaryGrowthRate: plan.salaryGrowthRate,
        ssMonthlyAtFra: plan.expectedSocialSecurityMonthly,
      },
    });

    const accounts = await tx.financialAccount.findMany({
      where: { householdId },
      select: { id: true, name: true, type: true },
    });
    await tx.retirementAccountSettings.createMany({
      data: accounts
        .filter((a) => defaultIncluded(a.type))
        .map((a) => ({
          householdId,
          financialAccountId: a.id,
          personId: person.id,
          included: true,
          kind: defaultKind(a.type, a.name),
        })),
      skipDuplicates: true,
    });
  });
}

/** Null without enough history. Loan payments count, since no dated cost covers them yet. */
async function yearlySpending(householdId: string, todayISO: string): Promise<number | null> {
  const suggestion = suggestSpending(await loadSpendingTxns(householdId, todayISO), todayISO);
  if (!suggestion) return null;
  const counted = suggestion.lines.filter((l) => l.included || l.reason === "loan");
  return totalFor(suggestion.lines, new Set(counted.map((l) => l.key)));
}
