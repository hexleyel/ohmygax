import { NextRequest } from "next/server";
import { closeCashSession } from "@/lib/closeCashSession";

export async function POST(req: NextRequest) {
  return closeCashSession(req);
}
