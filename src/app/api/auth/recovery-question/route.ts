import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcrypt";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";

export async function GET(req: NextRequest) {
  try {
    const admin = requireAuth(req, "admin");
    const account = await db.user.findUnique({
      where: { user_id: admin.user_id },
      select: { security_question: true, security_answer_hash: true },
    });
    return NextResponse.json({
      question: account?.security_question ?? "",
      configured: Boolean(account?.security_question && account.security_answer_hash),
    });
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Could not load Administrator recovery question:", error);
    return NextResponse.json({ error: "Could not load your recovery settings." }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  try {
    const admin = requireAuth(req, "admin");
    const body = await req.json().catch(() => null);
    const question = typeof body?.question === "string" ? body.question.trim() : "";
    const answer = typeof body?.answer === "string" ? body.answer.trim() : "";
    if (!question || question.length > 255 || !answer || answer.length > 255) {
      return NextResponse.json({ error: "Enter a recovery question and answer, each no longer than 255 characters." }, { status: 400 });
    }

    const answerHash = await bcrypt.hash(answer.toLocaleLowerCase("en"), 12);
    await db.$transaction(async (tx) => {
      await tx.user.update({
        where: { user_id: admin.user_id },
        data: { security_question: question, security_answer_hash: answerHash },
      });
      await writeAuditLog(tx, {
        user: admin,
        action: "ADMIN_RECOVERY_QUESTION_UPDATE",
        module: "Settings",
        details: "Updated their Administrator recovery question and answer.",
      });
    });
    return NextResponse.json({ success: true, question, configured: true });
  } catch (error) {
    if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Could not save Administrator recovery question:", error);
    return NextResponse.json({ error: "Could not save your recovery settings. Please try again." }, { status: 500 });
  }
}
