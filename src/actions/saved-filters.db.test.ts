import { beforeEach, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { makeHousehold, resetDb } from "@/test/db";

const session = { userId: "" };
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireUser: async () => session }));
vi.mock("@/lib/user-tz", async (original) => ({
  ...(await original<typeof import("@/lib/user-tz")>()),
  userTodayISO: async () => "2026-12-21",
}));

import { getSavedFilters } from "@/lib/queries/saved-filters";
import { deleteFilterAction, importFiltersAction, saveFilterAction } from "./saved-filters";

let userId: string;
const filter = (name: string, search = "uber") => ({
  name, search, types: [], statuses: [], cats: ["c1"], accts: [], tags: [], recurring: [],
});

beforeEach(async () => {
  await resetDb();
  ({ userId } = await makeHousehold());
  session.userId = userId;
});

const saved = async (id = userId) => (await getSavedFilters(id)).map((f) => [f.name, f.search]);

it("follows the account, and saving a name again replaces it", async () => {
  await saveFilterAction(filter("Rides"));
  await saveFilterAction(filter("Rides", "lyft"));
  expect(await saved()).toEqual([["Rides", "lyft"]]);
  await deleteFilterAction("Rides");
  expect(await saved()).toEqual([]);
});

it("belongs to one person", async () => {
  await saveFilterAction(filter("Rides"));
  const other = await makeHousehold("Other");
  session.userId = other.userId;
  await deleteFilterAction("Rides");
  expect(await saved(other.userId)).toEqual([]);
  expect(await saved()).toHaveLength(1);
});

it("takes in what a browser had saved without replacing newer ones", async () => {
  await saveFilterAction(filter("Rides", "lyft"));
  // Filters from before tags and recurring existed lack those keys.
  const old = { name: "Coffee", search: "cafe", types: [], statuses: [], cats: [], accts: [] };
  expect(await importFiltersAction([filter("Rides"), old, { nonsense: true }])).toMatchObject({ ok: true });
  expect(await saved()).toEqual([["Coffee", "cafe"], ["Rides", "lyft"]]);
});
