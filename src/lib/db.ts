import { PrismaClient } from "@/generated/prisma/client";
import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import { mariaDbAdapterUrl } from "@/lib/databaseUrl";

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
  prismaClientConstructor?: typeof PrismaClient;
  prismaClientSchemaRevision?: string;
};

// Bump this when a regenerated schema changes fields used by live routes.
const prismaClientSchemaRevision = "delivery-item-unit-price-v1";

function createClient() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error(
      "DATABASE_URL is not set. Run `npm run setup` to create .env and initialize the database.",
    );
  }

  const adapter = new PrismaMariaDb(mariaDbAdapterUrl(databaseUrl));
  return new PrismaClient({ adapter });
}

const cachedClientIsCurrent = Boolean(
  globalForPrisma.prisma &&
  globalForPrisma.prismaClientConstructor === PrismaClient &&
  globalForPrisma.prismaClientSchemaRevision === prismaClientSchemaRevision,
);
if (globalForPrisma.prisma && !cachedClientIsCurrent) {
  void globalForPrisma.prisma.$disconnect().catch((error) => {
    console.warn("Could not disconnect stale Prisma client after client regeneration:", error);
  });
}

const prisma = cachedClientIsCurrent ? globalForPrisma.prisma! : createClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
  globalForPrisma.prismaClientConstructor = PrismaClient;
  globalForPrisma.prismaClientSchemaRevision = prismaClientSchemaRevision;
}

export default prisma;
