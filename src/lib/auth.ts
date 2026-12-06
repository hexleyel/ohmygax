import jwt from "jsonwebtoken";
import { NextRequest } from "next/server";

const JWT_SECRET = process.env.JWT_SECRET || "dev-secret";

export type SessionUser = {
  user_id: number;
  username: string;
  full_name: string;
  role: "admin" | "cashier";
  must_change_password?: boolean;
  loginAt?: string;
};

export type PosOverrideType = "quantity" | "unit_price";
export type PosDiscountOverrideAuthorization = {
  user_id: number;
  admin_id: number;
  discount_id: number;
  amount: number;
  nonce: string;
};
export type PosOverrideAuthorization = {
  user_id: number;
  admin_id: number;
  product_id: number;
  override_type: PosOverrideType;
  quantity?: number;
  unit_price?: number;
  nonce: string;
};

export class AuthError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export function signJwt(payload: SessionUser) {
  // verifyJwt returns the decoded token, which carries `iat`/`exp`. Re-signing
  // such an object while also passing `expiresIn` makes jsonwebtoken throw
  // ("the payload already has an exp property"), so strip the claims first.
  const { iat, exp, ...claims } = payload as SessionUser & {
    iat?: number;
    exp?: number;
  };
  void iat;
  void exp;
  return jwt.sign(claims, JWT_SECRET, { expiresIn: "8h" });
}

export function verifyJwt(token: string) {
  return jwt.verify(token, JWT_SECRET) as SessionUser;
}

export function signPosOverrideToken(payload: PosOverrideAuthorization) {
  return jwt.sign({ ...payload, purpose: "pos-override" }, JWT_SECRET, { expiresIn: "10m" });
}

export function verifyPosOverrideToken(token: string): PosOverrideAuthorization | null {
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as PosOverrideAuthorization & { purpose?: string };
    if (
      decoded.purpose !== "pos-override" ||
      !Number.isInteger(decoded.user_id) ||
      !Number.isInteger(decoded.admin_id) ||
      !Number.isInteger(decoded.product_id) ||
      !decoded.nonce ||
      (decoded.override_type !== "quantity" && decoded.override_type !== "unit_price")
    ) return null;
    if (decoded.override_type === "quantity" && (!Number.isInteger(decoded.quantity) || Number(decoded.quantity) < 1)) return null;
    if (decoded.override_type === "unit_price" && (!Number.isFinite(decoded.unit_price) || Number(decoded.unit_price) <= 0)) return null;
    const { purpose: _purpose, ...authorization } = decoded;
    return authorization;
  } catch {
    return null;
  }
}

export function signPosDiscountOverrideToken(payload: PosDiscountOverrideAuthorization) {
  return jwt.sign({ ...payload, purpose: "pos-discount-override" }, JWT_SECRET, { expiresIn: "10m" });
}

export function verifyPosDiscountOverrideToken(token: string): PosDiscountOverrideAuthorization | null {
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as PosDiscountOverrideAuthorization & { purpose?: string };
    if (decoded.purpose !== "pos-discount-override" || !Number.isInteger(decoded.user_id) || !Number.isInteger(decoded.admin_id) || !Number.isInteger(decoded.discount_id) || !Number.isFinite(decoded.amount) || decoded.amount < 0 || !decoded.nonce) return null;
    const { purpose: _purpose, ...authorization } = decoded;
    return authorization;
  } catch {
    return null;
  }
}

export function createSessionCookie(token: string) {
  const secure = process.env.NODE_ENV === "production";
  return `ohmygas_session=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${60 * 60 * 8}${secure ? "; Secure" : ""}`;
}

export function clearSessionCookie() {
  return "ohmygas_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0";
}

type PendingTwoFactor = { user_id: number };
type PendingLoginConfirmation = { user_id: number };

export function signPendingTwoFactor(payload: PendingTwoFactor) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: "5m" });
}

export function verifyPendingTwoFactor(token: string) {
  return jwt.verify(token, JWT_SECRET) as PendingTwoFactor;
}

export function createPendingCookie(token: string) {
  const secure = process.env.NODE_ENV === "production";
  return `ohmygas_pending=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=300${secure ? "; Secure" : ""}`;
}

export function signPendingLoginConfirmation(payload: PendingLoginConfirmation) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: "10m" });
}

export function verifyPendingLoginConfirmation(token: string) {
  return jwt.verify(token, JWT_SECRET) as PendingLoginConfirmation;
}

export function createLoginConfirmationCookie(token: string) {
  const secure = process.env.NODE_ENV === "production";
  return `ohmygas_login_confirmation=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=600${secure ? "; Secure" : ""}`;
}

export function clearLoginConfirmationCookie() {
  return "ohmygas_login_confirmation=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0";
}

export function getLoginConfirmationFromRequest(req: NextRequest) {
  const token = req.cookies.get("ohmygas_login_confirmation")?.value;
  if (!token) return null;
  try { return verifyPendingLoginConfirmation(token); } catch { return null; }
}

export function clearPendingCookie() {
  return "ohmygas_pending=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0";
}

export function getPendingFromRequest(req: NextRequest) {
  const cookie = req.cookies.get("ohmygas_pending")?.value;
  if (!cookie) return null;
  try {
    return verifyPendingTwoFactor(cookie);
  } catch {
    return null;
  }
}

export function getSessionFromRequest(req: NextRequest) {
  const cookie = req.cookies.get("ohmygas_session")?.value;
  if (!cookie) return null;

  try {
    return verifyJwt(cookie);
  } catch {
    return null;
  }
}

/** Throws AuthError(401) if not logged in, AuthError(403) if role doesn't match. */
export function requireAuth(req: NextRequest, role?: "admin" | "cashier") {
  const session = getSessionFromRequest(req);
  if (!session) throw new AuthError("Not authenticated", 401);
  if (role && session.role !== role) {
    throw new AuthError("Forbidden", 403);
  }
  return session;
}
