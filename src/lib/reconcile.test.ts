import { expect, it } from "vitest";
import { balanceEffect, remaining, soleCulprit } from "./reconcile";

const t = (id: string, type: "INCOME" | "EXPENSE", amount: number) => ({ id, type, amount });

it("adds deposits to a bank balance and charges to what a card owes", () => {
  expect(balanceEffect(t("a", "INCOME", 5), true)).toBe(500);
  expect(balanceEffect(t("a", "EXPENSE", 5), true)).toBe(-500);
  expect(balanceEffect(t("a", "EXPENSE", 5), false)).toBe(500);
  expect(balanceEffect(t("a", "EXPENSE", -5), false)).toBe(-500);
});

it("adds up cents exactly", () => {
  expect(remaining({ opening: 0, closing: 0.3, isAsset: true }, [t("a", "INCOME", 0.1), t("b", "INCOME", 0.2)])).toBe(0);
});

it("names the one transaction whose checkbox would settle the difference", () => {
  const rows = [t("a", "EXPENSE", 20), t("b", "EXPENSE", 5), t("c", "INCOME", 7)];
  // Unchecked b explains being $5 too high; a checked a explains $20 too low.
  expect(soleCulprit(-500, rows, new Set(["a"]), true)?.id).toBe("b");
  expect(soleCulprit(2000, rows, new Set(["a"]), true)?.id).toBe("a");
  expect(soleCulprit(-600, rows, new Set(["a"]), true)).toBeNull();
  expect(soleCulprit(-500, [...rows, t("d", "EXPENSE", 5)], new Set(["a"]), true)).toBeNull();
});
