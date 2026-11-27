import type { Prisma } from "@/generated/prisma/client";
import db from "@/lib/db";

type TxClient = typeof db | Prisma.TransactionClient;

/**
 * Category codes recognized as LPG cylinders. Keep name/code matching here so
 * existing categories continue working even when their legacy flag is unset.
 */
export async function cylinderCategoryCodes(tx: TxClient = db) {
  const rows = await tx.category.findMany({
    where: {
      OR: [
        { code: { in: ["cylinder", "lpg"] } },
        { name: { equals: "cylinder" } },
        { name: { equals: "lpg" } },
        { name: { contains: "lpg cylinder" } },
        { name: { contains: "gas cylinder" } },
      ],
    },
    select: { code: true },
  });
  return new Set(rows.map((r) => r.code));
}
