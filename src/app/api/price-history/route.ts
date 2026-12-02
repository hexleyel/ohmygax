import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { serialize } from "@/lib/serialize";

export async function GET(req: NextRequest) {
  try {
    requireAuth(req, "admin");
    const params = new URL(req.url).searchParams;
    const from = params.get("from");
    const to = params.get("to");
    const search = params.get("search")?.trim() ?? "";
    const requestedOffset = Number(params.get("tzOffset"));
    const tzOffset = Number.isFinite(requestedOffset) && Math.abs(requestedOffset) <= 840 ? requestedOffset : 0;
    const histories = await db.priceHistory.findMany({
      include: {
        product: { select: { sku: true, name: true } },
        changedBy: { select: { full_name: true } },
        authorizedBy: { select: { full_name: true, role: true } },
      },
      orderBy: [{ changed_at: "desc" }, { history_id: "desc" }],
    });
    const searchLower = search.toLowerCase();
    const start = from ? new Date(`${from}T00:00:00.000Z`) : null;
    const end = to ? new Date(`${to}T00:00:00.000Z`) : null;
    if (start) start.setUTCMinutes(start.getUTCMinutes() + tzOffset);
    if (end) {
      end.setUTCDate(end.getUTCDate() + 1);
      end.setUTCMinutes(end.getUTCMinutes() + tzOffset);
    }
    const changes = histories.filter((entry) => {
      const date = new Date(entry.changed_at);
      const productMatch = !searchLower || entry.product.name.toLowerCase().includes(searchLower);
      return productMatch && (!start || date >= start) && (!end || date < end);
    });

    return NextResponse.json(serialize({ changes }));
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
