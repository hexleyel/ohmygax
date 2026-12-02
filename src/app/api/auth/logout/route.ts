import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { clearLoginConfirmationCookie, clearPendingCookie, clearSessionCookie, getSessionFromRequest } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";

export async function POST(req: NextRequest) {
  // Read the session before clearing it so the logout can be attributed.
  const session = getSessionFromRequest(req);
  if (session) {
    try {
      await writeAuditLog(db, {
        user: session,
        action: "LOGOUT",
        module: "Authentication",
        details: `${session.username} logged out`,
      });
    } catch (error) {
      // Clear the session even if audit storage is temporarily unavailable.
      console.error("Logout audit log failed:", error);
    }
  }

  const response = NextResponse.json({ success: true });
  response.headers.set("Set-Cookie", clearSessionCookie());
  response.headers.append("Set-Cookie", clearPendingCookie());
  response.headers.append("Set-Cookie", clearLoginConfirmationCookie());
  return response;
}
