import { prisma } from "@/lib/prisma";

/** Users own everything through cascades, so this empties the database. */
export async function resetDb() {
  if (!process.env.DATABASE_URL?.includes("moolah_dbtest")) {
    throw new Error("resetDb only runs against the throwaway test database");
  }
  await prisma.user.deleteMany();
}

export async function makeHousehold(name = "Owner") {
  const user = await prisma.user.create({ data: { name, email: `${name.toLowerCase()}@test.local` } });
  const household = await prisma.household.create({
    data: { name: "Test", ownerId: user.id, members: { create: { userId: user.id, role: "OWNER" } } },
  });
  return { userId: user.id, householdId: household.id };
}
