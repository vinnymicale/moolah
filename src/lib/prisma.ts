import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import { pgPoolConfig } from "@/lib/pg-ssl";

// Prisma 7 uses driver adapters. PrismaPg accepts a standard postgres
// connection string and works with Neon, local Postgres, or the bundled
// embedded-postgres used in development.
const connectionString = process.env.DATABASE_URL;

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

function createClient() {
  // pgPoolConfig moves an ambiguous sslmode out of the URL - see pg-ssl.ts.
  const adapter = new PrismaPg(pgPoolConfig(connectionString));
  return new PrismaClient({ adapter });
}

export const prisma = globalForPrisma.prisma ?? createClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
