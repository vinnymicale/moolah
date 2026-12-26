import { describe, expect, it } from "vitest";
import { suggestSpending, totalFor, type SpendingTxn } from "./spending";

const TODAY = "2026-12-25";

/** The 15th of the month `monthsAgo` months before TODAY's month. */
function dayIn(monthsAgo: number): string {
  return new Date(Date.UTC(2026, 11 - monthsAgo, 15)).toISOString().slice(0, 10);
}

function txn(monthsAgo: number, amount: number, categoryName = "Groceries", extra: Partial<SpendingTxn> = {}): SpendingTxn {
  return {
    date: dayIn(monthsAgo),
    amount,
    description: categoryName,
    categoryId: categoryName,
    categoryName,
    recurring: false,
    ...extra,
  };
}

function monthly(amount: number, categoryName = "Groceries", months = 12): SpendingTxn[] {
  return Array.from({ length: months }, (_, i) => txn(i + 1, amount, categoryName));
}

function suggest(txns: SpendingTxn[]) {
  const result = suggestSpending(txns, TODAY);
  if (!result) throw new Error("expected a suggestion");
  return result;
}

const lineFor = (txns: SpendingTxn[], label: string) => suggest(txns).lines.find((l) => l.label === label);

describe("suggestSpending", () => {
  it("adds up twelve months of spending", () => {
    expect(suggest(monthly(5000))).toMatchObject({ months: 12, amount: 60_000 });
  });

  it("nets off refunds", () => {
    expect(suggest([...monthly(5000), txn(3, -1000)]).amount).toBe(59_000);
  });

  it("annualizes a six month history", () => {
    expect(suggest(monthly(5000, "Groceries", 6))).toMatchObject({ months: 6, amount: 60_000 });
  });

  it("needs six complete months", () => {
    expect(suggestSpending(monthly(5000, "Groceries", 5), TODAY)).toBeNull();
    expect(suggestSpending([], TODAY)).toBeNull();
  });

  it("ignores the current month", () => {
    expect(suggest([...monthly(5000), txn(0, 9000)]).amount).toBe(60_000);
    expect(suggestSpending([...monthly(5000, "Groceries", 5), txn(0, 5000)], TODAY)).toBeNull();
  });

  it("uses only the last twelve months", () => {
    expect(suggest([...monthly(5000), txn(13, 700)])).toMatchObject({ months: 12, amount: 60_000 });
  });

  it("does not start the month count at a refund", () => {
    expect(suggest([...monthly(5000, "Groceries", 6), txn(10, -100)]).months).toBe(6);
  });

  it("rounds the total to the nearest 500", () => {
    expect(suggest(monthly(5030)).amount).toBe(60_500);
  });

  it("lists categories largest first and names missing ones", () => {
    const none = monthly(100).map((t) => ({ ...t, categoryId: null, categoryName: "" }));
    const lines = suggest([...none, ...monthly(300, "Dining Out")]).lines;
    expect(lines.map((l) => [l.label, l.annual])).toEqual([
      ["Dining Out", 3600],
      ["Uncategorized", 1200],
    ]);
  });

  it("drops categories that net to zero or less", () => {
    const lines = suggest([...monthly(5000), txn(2, 50, "Fees"), txn(1, -50, "Fees"), txn(1, -20, "Travel")]).lines;
    expect(lines.map((l) => l.label)).toEqual(["Groceries"]);
  });

  it.each([
    ["Taxes", "tax"],
    ["IRS payments", "tax"],
    ["Medical", "health"],
    ["Health", "health"],
    ["Dentist", "health"],
    ["Mortgage", "loan"],
    ["Debt Payment", "loan"],
    ["Debt", "loan"],
    ["Savings / Investing", "savings"],
    ["Investment", "savings"],
    ["Investments", "savings"],
    ["Retirement", "savings"],
    ["Student Loans", "loan"],
    ["Car payment", "loan"],
  ])("leaves %s unticked", (name, reason) => {
    const txns = [...monthly(5000), ...monthly(400, name)];
    expect(lineFor(txns, name)).toMatchObject({ included: false, reason });
    expect(suggest(txns).amount).toBe(60_000);
  });

  it.each(["Taxi", "Property tax", "Property Taxes", "Mortgage and property tax", "Rent / Mortgage", "Rent", "Supervision"])("keeps %s ticked", (name) => {
    expect(lineFor([...monthly(5000), ...monthly(400, name)], name)).toMatchObject({ included: true, reason: null });
  });

  it("gives a large unrepeated charge its own unticked line", () => {
    const sofa = txn(4, 8000, "Furniture", { description: "Sofa" });
    const result = suggest([...monthly(5000), sofa, txn(2, 100, "Furniture")]);
    expect(result.lines.find((l) => l.reason === "one-off")).toMatchObject({
      label: "Sofa (Aug 2026)",
      annual: 8000,
      included: false,
    });
    expect(result.lines.find((l) => l.label === "Furniture")).toMatchObject({ annual: 100 });
    expect(result.amount).toBe(60_000);
  });

  it("cancels a refunded charge before looking for one-offs", () => {
    const txns = [...monthly(5000), ...monthly(500, "Shopping"), txn(4, 4000, "Shopping"), txn(3, -4000, "Shopping")];
    const result = suggest(txns);
    expect(result.lines.find((l) => l.label === "Shopping")).toMatchObject({ annual: 6000 });
    expect(result.lines).toHaveLength(2);
  });

  it("pairs one refund with only one of two equal charges", () => {
    const result = suggest([...monthly(5000), txn(5, 800, "Shopping"), txn(4, 800, "Shopping"), txn(3, -800, "Shopping")]);
    expect(result.lines.find((l) => l.label === "Shopping")).toMatchObject({ annual: 800 });
  });

  it("does not cancel a charge in another category", () => {
    const txns = [...monthly(5000), txn(4, 4000, "Furniture"), txn(3, -4000, "Travel")];
    expect(lineFor(txns, "Furniture (Aug 2026)")).toMatchObject({ reason: "one-off" });
  });

  it("cancels a charge older than the twelve months against its refund", () => {
    expect(suggest([...monthly(5000), txn(13, 900), txn(2, -900)]).amount).toBe(60_000);
  });

  it("ignores a leftover refund as big as a one-off", () => {
    expect(suggest([...monthly(5000), txn(3, -4000)]).amount).toBe(60_000);
  });

  it.each([
    ["a stray early charge", [...monthly(5000, "Groceries", 6), txn(12, 20)]],
    ["a gap in the history", [1, 2, 3, 10, 11, 12].map((m) => txn(m, 5000))],
  ])("leaves quiet months out despite %s", (_, txns) => {
    expect(suggest(txns)).toMatchObject({ months: 6, amount: 60_000 });
  });

  it("counts a month at a quarter of the upper-quartile month and no lower", () => {
    expect(suggest([...monthly(5000, "Groceries", 6), txn(7, 1250)]).months).toBe(7);
    expect(suggest([...monthly(5000, "Groceries", 6), txn(7, 1249)]).months).toBe(6);
  });

  it.each([
    [5, 300],
    [4, 900],
  ])("is not fooled when only %i months are full and the rest hold %i", (full, light) => {
    const txns = Array.from({ length: 12 }, (_, i) => txn(i + 1, i < full ? 5000 : light));
    expect(suggestSpending(txns, TODAY)).toBeNull();
  });

  it("returns null when nothing would be counted", () => {
    expect(suggestSpending(monthly(5000, "Taxes"), TODAY)).toBeNull();
  });

  it.each([
    ["Property tax", 6000, 66_000],
    ["Insurance", 2400, 62_500],
  ])("keeps a yearly %s payment counted", (name, amount, total) => {
    const result = suggest([...monthly(5000), txn(4, amount, name)]);
    expect(result.lines.find((l) => l.label === name)).toMatchObject({ annual: amount, included: true });
    expect(result.amount).toBe(total);
  });

  it("keeps trips of different sizes in their category", () => {
    const trips = [txn(2, 2500, "Travel"), txn(5, 4000, "Travel"), txn(9, 6000, "Travel")];
    expect(lineFor([...monthly(5000), ...trips], "Travel")).toMatchObject({ annual: 12_500, included: true });
  });

  it("gives two charges in the same month separate keys", () => {
    const result = suggest([...monthly(5000), txn(4, 8000, "Furniture"), txn(4, 8000, "Furniture")]);
    const keys = result.lines.filter((l) => l.reason === "one-off").map((l) => l.key);
    expect(new Set(keys).size).toBe(2);
  });

  it.each([
    ["repeats monthly", monthly(1500, "Rent")],
    ["is recurring", [txn(4, 8000, "Rent", { recurring: true })]],
    ["has a charge of half its size in another month", [txn(4, 8000, "Rent"), txn(9, 4000, "Rent")]],
    ["is under 1,000", [txn(4, 999, "Rent")]],
    ["is under 3% of the year", [txn(4, 1500, "Rent")]],
  ])("does not treat a charge as a one-off when it %s", (_, extra) => {
    const lines = suggest([...monthly(5000), ...extra]).lines;
    expect(lines.filter((l) => l.reason === "one-off")).toEqual([]);
  });
});

describe("totalFor", () => {
  it("adds back every chosen line", () => {
    const { lines, amount } = suggest([...monthly(5000), ...monthly(1000, "Taxes"), txn(4, 8000, "Furniture")]);
    expect(totalFor(lines, new Set(lines.filter((l) => l.included).map((l) => l.key)))).toBe(amount);
    expect(totalFor(lines, new Set(lines.map((l) => l.key)))).toBe(80_000);
    expect(totalFor(lines, new Set())).toBe(0);
  });
});
