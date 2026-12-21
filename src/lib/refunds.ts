/**
 * A refund is an expense with a negative amount, so adding up a category's
 * expenses takes it off what was spent there. Screens show the plain amount.
 */
export function isRefund(t: { type: "INCOME" | "EXPENSE"; amount: unknown }): boolean {
  return t.type === "EXPENSE" && Number(t.amount) < 0;
}
