// Action-layer tests: demo-mode short-circuit, ownership checks and schema
// validation, with side-effecting imports stubbed.

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/household", () => ({ requireCapability: vi.fn() }));
vi.mock("@/lib/audit", () => ({ recordAudit: vi.fn() }));

const demoMode = { value: false };
vi.mock("@/lib/demo-guard", () => ({ isDemoMode: () => demoMode.value }));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    financialAccount: { findFirst: vi.fn() },
    contribution: { create: vi.fn(), findFirst: vi.fn(), delete: vi.fn() },
    contributionSchedule: { create: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    employerMatch: { upsert: vi.fn() },
    ytdContribution: { upsert: vi.fn(), deleteMany: vi.fn() },
    retirementPerson: { count: vi.fn() },
    retirementAccountSettings: { findFirst: vi.fn() },
    $transaction: vi.fn((ops: unknown[]) => Promise.all(ops)),
  },
}));

import {
  createContributionAction,
  deleteContributionAction,
  createScheduleAction,
  deleteScheduleAction,
  updateScheduleAction,
  saveEmployerMatchAction,
  saveYtdContributionsAction,
  clearYtdContributionsAction,
} from "./retirement";
import { recordAudit } from "@/lib/audit";
import { ForbiddenError } from "@/lib/forbidden";
import { prisma } from "@/lib/prisma";
import { requireCapability } from "@/lib/household";

const householdMock = vi.mocked(requireCapability);
const account = vi.mocked(prisma.financialAccount);
const contribution = vi.mocked(prisma.contribution);
const schedule = vi.mocked(prisma.contributionSchedule);
const match = vi.mocked(prisma.employerMatch);
const ytd = vi.mocked(prisma.ytdContribution);

const validContribution = {
  financialAccountId: "a1",
  date: "2026-03-01",
  amount: 1_000,
  source: "EMPLOYEE_PRETAX" as const,
};

beforeEach(() => {
  vi.clearAllMocks();
  demoMode.value = false;
  householdMock.mockResolvedValue({ userId: "u1", householdId: "h1" } as Awaited<ReturnType<typeof requireCapability>>);
  account.findFirst.mockResolvedValue({ name: "Work 401k" } as never);
  contribution.create.mockResolvedValue({ id: "c1" } as never);
  schedule.create.mockResolvedValue({ id: "s1" } as never);
  match.upsert.mockResolvedValue({ id: "m1" } as never);
  ytd.deleteMany.mockResolvedValue({ count: 1 } as never);
  vi.mocked(prisma.retirementPerson.count).mockResolvedValue(0);
});

describe("demo-mode guard", () => {
  beforeEach(() => {
    demoMode.value = true;
  });

  it("short-circuits contribution creation without writing", async () => {
    expect(await createContributionAction(validContribution)).toEqual({ ok: true });
    expect(contribution.create).not.toHaveBeenCalled();
  });
});

describe("createContributionAction", () => {
  it("creates a contribution owned by the user", async () => {
    const r = await createContributionAction(validContribution);
    expect(r).toEqual({ ok: true });
    expect(contribution.create).toHaveBeenCalled();
  });

  it("rejects an account the user does not own", async () => {
    account.findFirst.mockResolvedValue(null);
    const r = await createContributionAction(validContribution);
    expect(r).toEqual({ ok: false, error: "Account not found" });
    expect(contribution.create).not.toHaveBeenCalled();
  });

  it("scopes the ownership check to the account id and the current user", async () => {
    await createContributionAction(validContribution);
    expect(account.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "a1", householdId: "h1" } }),
    );
  });

  it("rejects a zero amount", async () => {
    const r = await createContributionAction({ ...validContribution, amount: 0 });
    expect(r.ok).toBe(false);
  });

  it("rejects an unknown source", async () => {
    const r = await createContributionAction({
      ...validContribution,
      source: "NOT_A_SOURCE" as never,
    });
    expect(r.ok).toBe(false);
  });

  it("stores a prior-year designation", async () => {
    await createContributionAction({ ...validContribution, taxYear: 2025 });
    expect(contribution.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ taxYear: 2025 }) }),
    );
  });

  it("stores no designation when the tax year matches the deposit year", async () => {
    await createContributionAction({ ...validContribution, taxYear: 2026 });
    expect(contribution.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ taxYear: null }) }),
    );
  });

  it("stores no designation when none is given", async () => {
    await createContributionAction(validContribution);
    expect(contribution.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ taxYear: null }) }),
    );
  });

  it("rejects a tax year more than one year before the deposit", async () => {
    const r = await createContributionAction({ ...validContribution, taxYear: 2024 });
    expect(r.ok).toBe(false);
    expect(contribution.create).not.toHaveBeenCalled();
  });

  it("rejects a tax year after the deposit year", async () => {
    const r = await createContributionAction({ ...validContribution, taxYear: 2027 });
    expect(r.ok).toBe(false);
    expect(contribution.create).not.toHaveBeenCalled();
  });
});

describe("deleteContributionAction", () => {
  it("refuses to delete another user's contribution", async () => {
    contribution.findFirst.mockResolvedValue(null);
    const r = await deleteContributionAction("c1");
    expect(r).toEqual({ ok: false, error: "Contribution not found" });
    expect(contribution.delete).not.toHaveBeenCalled();
  });

  it("deletes an owned contribution", async () => {
    contribution.findFirst.mockResolvedValue({ financialAccount: { name: "Work 401k" } } as never);
    const r = await deleteContributionAction("c1");
    expect(r).toEqual({ ok: true });
    expect(contribution.delete).toHaveBeenCalledWith({ where: { id: "c1" } });
  });

  it("scopes the ownership check to the contribution id and the current user", async () => {
    contribution.findFirst.mockResolvedValue({ financialAccount: { name: "Work 401k" } } as never);
    await deleteContributionAction("c1");
    expect(contribution.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "c1", householdId: "h1" } }),
    );
  });
});

describe("createScheduleAction", () => {
  it("creates a schedule owned by the user", async () => {
    const r = await createScheduleAction({
      financialAccountId: "a1",
      amount: 1_000,
      source: "EMPLOYEE_PRETAX",
      frequency: "MONTHLY",
      interval: 1,
      startDate: "2026-01-01",
      dayOfMonth: 1,
    });
    expect(r).toEqual({ ok: true });
    expect(schedule.create).toHaveBeenCalled();
  });

  it("rejects an interval below one", async () => {
    const r = await createScheduleAction({
      financialAccountId: "a1",
      amount: 1_000,
      source: "EMPLOYEE_PRETAX",
      frequency: "MONTHLY",
      interval: 0,
      startDate: "2026-01-01",
      dayOfMonth: 1,
    });
    expect(r.ok).toBe(false);
  });
});

describe("updateScheduleAction", () => {
  const validUpdate = {
    financialAccountId: "a1",
    basis: "PERCENT_OF_SALARY" as const,
    percentOfSalary: 6,
    source: "EMPLOYEE_PRETAX" as const,
    frequency: "BIWEEKLY" as const,
    interval: 1,
    startDate: "2026-01-01",
  };

  beforeEach(() => {
    schedule.findFirst.mockResolvedValue({ id: "s1", householdId: "h1" } as never);
  });

  it("refuses to edit another user's schedule", async () => {
    schedule.findFirst.mockResolvedValue(null);
    const r = await updateScheduleAction("s1", validUpdate);
    expect(r).toEqual({ ok: false, error: "Schedule not found" });
    expect(schedule.update).not.toHaveBeenCalled();
  });

  it("clears the dollar amount when switching to a percent basis", async () => {
    const r = await updateScheduleAction("s1", validUpdate);
    expect(r).toEqual({ ok: true });
    expect(schedule.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "s1" },
        data: expect.objectContaining({ amount: null, percentOfSalary: 6 }),
      }),
    );
  });

  it("clears the percent when switching back to dollars", async () => {
    const r = await updateScheduleAction("s1", {
      ...validUpdate,
      basis: "AMOUNT",
      percentOfSalary: null,
      amount: 500,
    });
    expect(r).toEqual({ ok: true });
    expect(schedule.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ amount: 500, percentOfSalary: null }),
      }),
    );
  });

  it("rejects a percent basis with no percent given", async () => {
    const r = await updateScheduleAction("s1", { ...validUpdate, percentOfSalary: null });
    expect(r.ok).toBe(false);
    expect(schedule.update).not.toHaveBeenCalled();
  });

  it("short-circuits in demo mode without writing", async () => {
    demoMode.value = true;
    expect(await updateScheduleAction("s1", validUpdate)).toEqual({ ok: true });
    expect(schedule.update).not.toHaveBeenCalled();
  });
});

describe("deleteScheduleAction", () => {
  it("refuses to archive another user's schedule", async () => {
    schedule.findFirst.mockResolvedValue(null);
    const r = await deleteScheduleAction("s1");
    expect(r).toEqual({ ok: false, error: "Schedule not found" });
    expect(schedule.update).not.toHaveBeenCalled();
  });

  it("archives an owned schedule", async () => {
    schedule.findFirst.mockResolvedValue({ financialAccount: { name: "Work 401k" } } as never);
    const r = await deleteScheduleAction("s1");
    expect(r).toEqual({ ok: true });
    expect(schedule.update).toHaveBeenCalledWith({
      where: { id: "s1" },
      data: { archived: true },
    });
  });

  it("scopes the ownership check to the schedule id and the current user", async () => {
    schedule.findFirst.mockResolvedValue({ financialAccount: { name: "Work 401k" } } as never);
    await deleteScheduleAction("s1");
    expect(schedule.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "s1", householdId: "h1" } }),
    );
  });
});

describe("saveEmployerMatchAction", () => {
  it("saves a valid tiered formula", async () => {
    const r = await saveEmployerMatchAction({
      financialAccountId: "a1",
      tiers: [{ matchPercent: 100, upToPercentOfSalary: 3 }],
      annualCap: null,
    });
    expect(r).toEqual({ ok: true });
    expect(match.upsert).toHaveBeenCalled();
  });

  it("rejects a tier covering zero percent of salary", async () => {
    const r = await saveEmployerMatchAction({
      financialAccountId: "a1",
      tiers: [{ matchPercent: 100, upToPercentOfSalary: 0 }],
      annualCap: null,
    });
    expect(r.ok).toBe(false);
    expect(match.upsert).not.toHaveBeenCalled();
  });
});

describe("saveYtdContributionsAction", () => {
  const valid = {
    financialAccountId: "a1",
    year: 2026,
    entries: [{ source: "EMPLOYEE_PRETAX" as const, amount: 18_000 }],
  };

  it("upserts a positive total", async () => {
    const r = await saveYtdContributionsAction(valid);
    expect(r).toEqual({ ok: true });
    expect(ytd.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          householdId_year_financialAccountId_source: {
            householdId: "h1",
            year: 2026,
            financialAccountId: "a1",
            source: "EMPLOYEE_PRETAX",
          },
        },
      }),
    );
  });

  it("deletes rather than stores a zero total", async () => {
    const r = await saveYtdContributionsAction({
      ...valid,
      entries: [{ source: "EMPLOYEE_ROTH", amount: 0 }],
    });
    expect(r).toEqual({ ok: true });
    expect(ytd.upsert).not.toHaveBeenCalled();
    expect(ytd.deleteMany).toHaveBeenCalledWith({
      where: { householdId: "h1", year: 2026, financialAccountId: "a1", source: "EMPLOYEE_ROTH" },
    });
  });

  it("rejects an account the user does not own", async () => {
    account.findFirst.mockResolvedValue(null as never);
    const r = await saveYtdContributionsAction(valid);
    expect(r.ok).toBe(false);
    expect(ytd.upsert).not.toHaveBeenCalled();
  });

  it("rejects a negative total", async () => {
    const r = await saveYtdContributionsAction({
      ...valid,
      entries: [{ source: "EMPLOYEE_PRETAX", amount: -5 }],
    });
    expect(r.ok).toBe(false);
    expect(ytd.upsert).not.toHaveBeenCalled();
  });

  it("short-circuits in demo mode", async () => {
    demoMode.value = true;
    expect(await saveYtdContributionsAction(valid)).toEqual({ ok: true });
    expect(ytd.upsert).not.toHaveBeenCalled();
  });
});

describe("clearYtdContributionsAction", () => {
  it("deletes every total for the year, scoped to the current user", async () => {
    const r = await clearYtdContributionsAction(2026);
    expect(r).toEqual({ ok: true });
    expect(ytd.deleteMany).toHaveBeenCalledWith({ where: { householdId: "h1", year: 2026 } });
  });

  it("short-circuits in demo mode", async () => {
    demoMode.value = true;
    expect(await clearYtdContributionsAction(2026)).toEqual({ ok: true });
    expect(ytd.deleteMany).not.toHaveBeenCalled();
  });
});

describe("percent-of-salary schedules need an owner", () => {
  const percent = {
    financialAccountId: "a1",
    basis: "PERCENT_OF_SALARY" as const,
    percentOfSalary: 6,
    source: "EMPLOYEE_PRETAX" as const,
    frequency: "MONTHLY" as const,
    interval: 1,
    startDate: "2026-01-01",
  };
  const saves = [
    ["creating", () => createScheduleAction(percent)],
    ["updating", () => updateScheduleAction("s1", percent)],
  ] as const;

  beforeEach(() => {
    schedule.findFirst.mockResolvedValue({ id: "s1" } as never);
    vi.mocked(prisma.retirementAccountSettings.findFirst).mockResolvedValue(null);
  });

  it.each(saves)("refuses %s one on an account with no owner", async (_, save) => {
    vi.mocked(prisma.retirementPerson.count).mockResolvedValue(1);
    expect(await save()).toEqual({ ok: false, error: "Choose who owns this account first." });
    expect(schedule.create).not.toHaveBeenCalled();
    expect(schedule.update).not.toHaveBeenCalled();
  });

  it.each(saves)("allows %s one before the household has any people", async (_, save) => {
    vi.mocked(prisma.retirementPerson.count).mockResolvedValue(0);
    expect((await save()).ok).toBe(true);
  });

  it("allows one once the account has an owner", async () => {
    vi.mocked(prisma.retirementPerson.count).mockResolvedValue(2);
    vi.mocked(prisma.retirementAccountSettings.findFirst).mockResolvedValue({ personId: "p1" } as never);
    expect((await createScheduleAction(percent)).ok).toBe(true);
    expect(prisma.retirementAccountSettings.findFirst).toHaveBeenCalledWith({
      where: { householdId: "h1", financialAccountId: "a1" },
      select: { personId: true },
    });
  });
});

describe("audit trail", () => {
  const scheduled = {
    financialAccountId: "a1",
    basis: "AMOUNT" as const,
    amount: 98_765,
    source: "EMPLOYEE_PRETAX" as const,
    frequency: "MONTHLY" as const,
    interval: 1,
    startDate: "2026-01-01",
  };
  const ytdTotals = {
    financialAccountId: "a1",
    year: 2026,
    entries: [{ source: "EMPLOYEE_PRETAX" as const, amount: 98_765 }],
  };
  const formula = {
    financialAccountId: "a1",
    tiers: [{ matchPercent: 73, upToPercentOfSalary: 3 }],
    annualCap: 98_765,
  };
  const writes = [
    [
      "adding a contribution",
      () => createContributionAction({ ...validContribution, amount: 98_765, note: "98765 bonus" }),
      { action: "retirement.contribution.save", entityType: "Contribution", entityId: "c1", summary: "Work 401k" },
    ],
    [
      "deleting a contribution",
      () => deleteContributionAction("c1"),
      { action: "retirement.contribution.delete", entityType: "Contribution", entityId: "c1", summary: "Work 401k" },
    ],
    [
      "adding a schedule",
      () => createScheduleAction(scheduled),
      { action: "retirement.schedule.save", entityType: "ContributionSchedule", entityId: "s1", summary: "Work 401k" },
    ],
    [
      "editing a schedule",
      () => updateScheduleAction("s1", scheduled),
      { action: "retirement.schedule.save", entityType: "ContributionSchedule", entityId: "s1", summary: "Work 401k" },
    ],
    [
      "deleting a schedule",
      () => deleteScheduleAction("s1"),
      { action: "retirement.schedule.delete", entityType: "ContributionSchedule", entityId: "s1", summary: "Work 401k" },
    ],
    [
      "saving year-to-date totals",
      () => saveYtdContributionsAction(ytdTotals),
      { action: "retirement.ytd.save", entityType: "YtdContribution", summary: "Work 401k for 2026" },
    ],
    [
      "clearing year-to-date totals",
      () => clearYtdContributionsAction(2026),
      { action: "retirement.ytd.delete", entityType: "YtdContribution", summary: "All accounts for 2026" },
    ],
    [
      "saving an employer match",
      () => saveEmployerMatchAction(formula),
      { action: "retirement.match.save", entityType: "EmployerMatch", entityId: "m1", summary: "Work 401k" },
    ],
  ] as const;

  beforeEach(() => {
    const owned = { financialAccount: { name: "Work 401k" } };
    contribution.findFirst.mockResolvedValue(owned as never);
    schedule.findFirst.mockResolvedValue(owned as never);
  });

  // An exact match, so no amount can appear anywhere in the entry.
  it.each(writes)("records %s once, by account and without amounts", async (_, write, entry) => {
    expect(await write()).toEqual({ ok: true });
    expect(vi.mocked(recordAudit).mock.calls).toEqual([[{ householdId: "h1", actorId: "u1", ...entry }]]);
  });

  it.each(writes)("records nothing for %s in demo mode", async (_, write) => {
    demoMode.value = true;
    await write();
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it("records nothing when there were no year-to-date totals to clear", async () => {
    ytd.deleteMany.mockResolvedValue({ count: 0 } as never);
    expect(await clearYtdContributionsAction(2026)).toEqual({ ok: true });
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it.each(writes)("records nothing for %s without permission", async (_, write) => {
    householdMock.mockRejectedValue(new ForbiddenError("You can't edit the retirement plan."));
    expect((await write()).ok).toBe(false);
    expect(recordAudit).not.toHaveBeenCalled();
  });

  // Clearing names no account or row, so permission is all that can refuse it.
  it.each(writes.filter(([name]) => name !== "clearing year-to-date totals"))(
    "records nothing for %s that belongs to someone else",
    async (_, write) => {
      account.findFirst.mockResolvedValue(null);
      contribution.findFirst.mockResolvedValue(null);
      schedule.findFirst.mockResolvedValue(null);
      expect((await write()).ok).toBe(false);
      expect(recordAudit).not.toHaveBeenCalled();
    },
  );

  it("records nothing when the database refuses to clear the totals", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    ytd.deleteMany.mockRejectedValue(new Error("offline"));
    expect((await clearYtdContributionsAction(2026)).ok).toBe(false);
    logged.mockRestore();
    expect(recordAudit).not.toHaveBeenCalled();
  });
});
