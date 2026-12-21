import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { makeHousehold, resetDb } from "@/test/db";

const itemRemove = vi.fn();
const session = { userId: "" };
vi.mock("@/lib/plaid", () => ({ getPlaidClient: async () => ({ itemRemove }) }));
vi.mock("@/lib/session", () => ({ getSession: async () => ({ user: { id: session.userId } }), requireUser: vi.fn() }));

import { DELETE } from "./route";

let id: string;
beforeEach(async () => {
  await resetDb();
  itemRemove.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
  const h = await makeHousehold();
  session.userId = h.userId;
  id = (await prisma.plaidItem.create({ data: { householdId: h.householdId, itemId: "i", accessToken: "t" } })).id;
});

const disconnect = (query = "") =>
  DELETE(new NextRequest(`http://localhost/api/plaid/item/${id}${query}`, { method: "DELETE" }), {
    params: Promise.resolve({ itemId: id }),
  });
const plaidError = (error_code: string) => Object.assign(new Error("400"), { response: { data: { error_code } } });

it("keeps the connection when Plaid couldn't remove it", async () => {
  itemRemove.mockRejectedValue(plaidError("INTERNAL_SERVER_ERROR"));
  const res = await disconnect();
  expect(res.status).toBe(502);
  expect(await res.json()).toMatchObject({ canForce: true });
  expect(await prisma.plaidItem.count()).toBe(1);
});

it("removes it anyway when asked to", async () => {
  itemRemove.mockRejectedValue(plaidError("INTERNAL_SERVER_ERROR"));
  expect((await disconnect("?force=1")).status).toBe(200);
  expect(await prisma.plaidItem.count()).toBe(0);
});

it("removes a connection Plaid has already forgotten", async () => {
  itemRemove.mockRejectedValue(plaidError("ITEM_NOT_FOUND"));
  expect((await disconnect()).status).toBe(200);
  expect(await prisma.plaidItem.count()).toBe(0);
});
