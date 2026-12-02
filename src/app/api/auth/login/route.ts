import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcrypt";
import db from "@/lib/db";
import { createLoginConfirmationCookie, createPendingCookie, signPendingLoginConfirmation, signPendingTwoFactor } from "@/lib/auth";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    if (
      !body ||
      typeof body.username !== "string" ||
      typeof body.password !== "string" ||
      !body.username.trim() ||
      !body.password
    ) {
      return NextResponse.json(
        { success: false, error: "Enter your username and password." },
        { status: 400 },
      );
    }

    const user = await db.user.findUnique({
      where: { username: body.username.trim() },
    });

    if (!user || !(await bcrypt.compare(body.password, user.password))) {
      return NextResponse.json(
        { success: false, error: "Invalid credentials" },
        { status: 401 },
      );
    }

    if (user.status !== "active") {
      return NextResponse.json(
        { success: false, error: "Account is inactive. Please contact an administrator." },
        { status: 403 },
      );
    }

    if (user.two_factor_enabled) {
      const pendingToken = signPendingTwoFactor({ user_id: user.user_id });
      const response = NextResponse.json({
        success: false,
        two_factor_required: true,
      });
      response.headers.set("Set-Cookie", createPendingCookie(pendingToken));
      return response;
    }

    const confirmationToken = signPendingLoginConfirmation({ user_id: user.user_id });

    const response = NextResponse.json({
      success: true,
      role: user.role,
      full_name: user.full_name,
      must_change_password: user.must_change_password,
      two_factor_enabled: user.two_factor_enabled,
      login_confirmation_required: true,
    });
    response.headers.set("Set-Cookie", createLoginConfirmationCookie(confirmationToken));

    return response;
  } catch (error) {
    console.error("LOGIN_ERROR:", error);
    return NextResponse.json(
      { success: false, error: "Unable to sign in right now. Please try again." },
      { status: 500 },
    );
  }
}
