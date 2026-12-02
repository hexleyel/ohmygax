"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSession } from "@/context/SessionContext";
import { formatSystemDateTime } from "@/lib/date-time";

export default function TwoFactorAuthenticationPage() {
  const { user, loading, refresh } = useSession();
  const router = useRouter();

  if (loading) {
    return <div className="flex min-h-screen items-center justify-center bg-[#f1f5f9]" />;
  }

  if (user && user.role !== "admin") {
    // 2FA setup/management is admin-only server-side; keep cashiers from
    // even seeing the form (their requests would just 403).
    router.replace("/dashboard");
    return <div className="flex min-h-screen items-center justify-center bg-[#f1f5f9]" />;
  }

  return user ? <ManageTwoFactor /> : <VerifyTwoFactor onVerified={refresh} />;
}

function VerifyTwoFactor({ onVerified }: { onVerified: () => Promise<void> }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [confirmation, setConfirmation] = useState<{
    fullName: string;
    role: "admin" | "cashier";
    sameDayPinRequired?: boolean;
    sameDayReason?: "x_report_generated" | "closed_shift_without_x_report" | null;
    storeDate?: string;
    shiftId?: number | null;
  } | null>(null);
  const [adminPin, setAdminPin] = useState("");
  const [now, setNow] = useState<Date | null>(null);
  const [confirming, setConfirming] = useState(false);
  const router = useRouter();

  useEffect(() => { setNow(new Date()); const timer = window.setInterval(() => setNow(new Date()), 1000); return () => window.clearInterval(timer); }, []);
  const clockLabel = now ? formatSystemDateTime(now) : "";

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/two-factor/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setError(data.error || "Verification failed");
        return;
      }
      setAdminPin("");
      setConfirmation({ fullName: data.full_name || "User", role: data.role || "admin" });
    } finally {
      setSubmitting(false);
    }
  }

  async function confirmLogin() {
    if (!now) return;
    setConfirming(true);
    setError("");
    try {
      const res = await fetch("/api/auth/confirm-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ loginAt: now.toISOString(), ...(adminPin ? { admin_pin: adminPin } : {}) }) });
      const result = await res.json();
      if (!res.ok || !result.success) {
        if (result.same_day_pin_required) {
          setConfirmation((current) => current ? {
            ...current,
            sameDayPinRequired: true,
            sameDayReason: result.same_day_reason,
            storeDate: result.store_date,
            shiftId: result.shift_id,
          } : current);
        } else if (res.status === 401) {
          setConfirmation(null);
        }
        setError(result.error || "Unable to confirm login.");
        return;
      }
      setAdminPin("");
      await onVerified();
      router.push(result.must_change_password ? "/settings?forcePasswordChange=1" : result.role === "cashier" ? "/transactions/cash-management" : "/dashboard");
    } finally { setConfirming(false); }
  }

  async function cancelLogin() { await fetch("/api/auth/logout", { method: "POST" }); setConfirmation(null); setCode(""); }

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 text-slate-900">
      <div className="w-full max-w-sm rounded-2xl border border-[#e2e8f0] bg-[#ffffff] p-8">
        <p className="mb-1 text-sm uppercase tracking-[0.3em] text-blue-600">OHMYGAS</p>
        <h1 className="mb-4 text-xl font-semibold">Two-Factor Verification</h1>
        <p className="mb-4 text-sm text-slate-500">
          Enter the 6-digit code from your authenticator app.
        </p>
        <p className="mb-4 rounded-lg bg-blue-50 px-3 py-2 text-center text-sm font-semibold text-slate-800">System Date &amp; Time<br />{clockLabel}</p>
        <form onSubmit={handleSubmit} className="space-y-3">
          <input
            className="w-full rounded-lg border border-[#e2e8f0] bg-[#f1f5f9] px-3 py-2 text-center text-lg tracking-[0.5em]"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
          />
          {error ? <p className="text-sm text-red-600">{error}</p> : null}
          <button
            disabled={submitting}
            className="w-full rounded-lg bg-blue-600 px-4 py-3 font-semibold text-white transition hover:bg-blue-700 disabled:opacity-60"
          >
            {submitting ? "Verifying…" : "Verify"}
          </button>
        </form>
      </div>
      {confirmation ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <section role="dialog" aria-modal="true" aria-labelledby="login-confirm-title" className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
            <h2 id="login-confirm-title" className="text-xl font-semibold text-slate-900">Confirm Date &amp; Time</h2>
            <div className="mt-5 space-y-4 rounded-xl bg-slate-50 p-4">
              <div><p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Signed-in User &amp; Role</p><p className="mt-1 font-semibold">{confirmation.fullName} ({confirmation.role.toUpperCase()})</p></div>
              <div><p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">System Date &amp; Time</p><p className="mt-1 font-semibold tabular-nums">{clockLabel}</p></div>
            </div>
            <p className="mt-4 text-sm leading-6 text-slate-600">Please confirm that the system date and time above are accurate before recording transactions, deliveries, or reports.</p>
            {confirmation.sameDayPinRequired ? (
              <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3">
                <p className="text-sm font-medium text-amber-900">Same-day Cashier re-entry requires an Administrator PIN because {confirmation.sameDayReason === "x_report_generated" ? "the X Report was already generated" : "a shift was closed without generating its X Report"}{confirmation.shiftId ? ` for shift #${confirmation.shiftId}` : ""}{confirmation.storeDate ? ` on ${confirmation.storeDate}` : ""}.</p>
                <label className="mt-3 block text-xs font-semibold uppercase tracking-wide text-slate-600">6-Digit Administrator PIN
                  <input type="password" inputMode="numeric" pattern="[0-9]{6}" autoComplete="one-time-code" maxLength={6} value={adminPin} onChange={(event) => setAdminPin(event.target.value.replace(/\D/g, "").slice(0, 6))} className="mt-1.5 w-full rounded-lg border border-amber-300 bg-white px-3 py-2.5 text-center text-lg tracking-[0.5em] outline-none focus:ring-2 focus:ring-blue-500" />
                </label>
              </div>
            ) : null}
            {error ? <p role="alert" className="mt-3 text-sm text-red-700">{error}</p> : null}
            <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
              <button type="button" disabled={confirming} onClick={cancelLogin} className="rounded-lg border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-600">Cancel / Log Out</button>
              <button type="button" disabled={confirming || Boolean(confirmation.sameDayPinRequired && !/^\d{6}$/.test(adminPin))} onClick={confirmLogin} className="rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60">{confirming ? "Confirming…" : confirmation.sameDayPinRequired ? "Authorize & Continue" : "Confirm & Continue"}</button>
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
}

function ManageTwoFactor() {
  const { user, refresh } = useSession();
  const [secret, setSecret] = useState("");
  const [otpauthUrl, setOtpauthUrl] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function startSetup() {
    setError("");
    const res = await fetch("/api/auth/two-factor/setup", { method: "POST" });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || "Failed to start 2FA setup");
      return;
    }
    setSecret(data.secret);
    setOtpauthUrl(data.otpauthUrl);
  }

  async function handleEnable(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const res = await fetch("/api/auth/two-factor/enable", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret, code }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || "Failed to enable 2FA");
      return;
    }
    setMessage("Two-factor authentication enabled.");
    setSecret("");
    setCode("");
    refresh();
  }

  async function handleDisable() {
    setError("");
    const res = await fetch("/api/auth/two-factor/disable", { method: "POST" });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || "Failed to disable 2FA");
      return;
    }
    setMessage("Two-factor authentication disabled.");
    refresh();
  }

  return (
    <div className="min-h-screen bg-slate-50 p-6 text-slate-900">
      <div className="mx-auto max-w-lg">
        <Link href="/settings" className="mb-4 inline-block text-xs text-slate-500 hover:text-blue-700">
          ← Back to Settings
        </Link>
        <p className="mb-1 text-sm uppercase tracking-[0.3em] text-blue-600">
          Settings
        </p>
        <h1 className="mb-6 text-2xl font-semibold uppercase">
          Two-Factor Authentication
        </h1>

        <div className="rounded-2xl border border-[#e2e8f0] bg-[#ffffff] p-6">
          <p className="mb-4 text-sm text-slate-500">
            Signed in as {user?.full_name}. Two-factor authentication adds an extra
            verification step using an authenticator app (e.g. Google Authenticator).
          </p>

          {!secret ? (
            <button
              type="button"
              onClick={startSetup}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-700"
            >
              Start Setup
            </button>
          ) : (
            <form onSubmit={handleEnable} className="space-y-3">
              <p className="text-xs text-slate-500">
                Scan this into your authenticator app, or enter the secret manually:
              </p>
              <p className="break-all rounded-lg border border-[#e2e8f0] bg-[#f1f5f9] p-3 font-mono text-xs">
                {secret}
              </p>
              <p className="break-all text-xs text-slate-400">{otpauthUrl}</p>
              <input
                className="w-full rounded-lg border border-[#e2e8f0] bg-[#f1f5f9] px-3 py-2 text-center text-lg tracking-[0.5em]"
                maxLength={6}
                placeholder="000000"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
              />
              <button className="w-full rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-700">
                Confirm &amp; Enable
              </button>
            </form>
          )}

          {error ? <p className="mt-3 text-sm text-red-600">{error}</p> : null}
          {message ? <p className="mt-3 text-sm text-emerald-700">{message}</p> : null}

          <button
            type="button"
            onClick={handleDisable}
            className="mt-4 text-xs text-slate-500 underline"
          >
            Disable two-factor authentication
          </button>
        </div>
      </div>
    </div>
  );
}
