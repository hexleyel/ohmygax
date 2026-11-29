"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "@/context/SessionContext";

export default function LoginPage() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [forgotOpen, setForgotOpen] = useState(false);
  const [recoveryUsername, setRecoveryUsername] = useState("");
  const [recoveryPin, setRecoveryPin] = useState("");
  const [recoveryPassword, setRecoveryPassword] = useState("");
  const [recoveryConfirmPassword, setRecoveryConfirmPassword] = useState("");
  const [showRecoveryPassword, setShowRecoveryPassword] = useState(false);
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [recoveryError, setRecoveryError] = useState("");
  const [recoverySuccess, setRecoverySuccess] = useState("");
  const router = useRouter();
  const { refresh } = useSession();

  useEffect(() => {
    if (!forgotOpen) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !recoveryBusy) setForgotOpen(false);
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [forgotOpen, recoveryBusy]);

  function openRecovery() {
    setRecoveryUsername(username);
    setRecoveryPin("");
    setRecoveryPassword("");
    setRecoveryConfirmPassword("");
    setRecoveryError("");
    setRecoverySuccess("");
    setShowRecoveryPassword(false);
    setForgotOpen(true);
  }

  function closeRecovery() {
    if (recoveryBusy) return;
    setForgotOpen(false);
    setRecoveryError("");
    setRecoveryPin("");
    setRecoveryPassword("");
    setRecoveryConfirmPassword("");
  }

  async function handlePasswordRecovery(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setRecoveryError("");
    if (recoveryPassword.length < 8) {
      setRecoveryError("New password must be at least 8 characters.");
      return;
    }
    if (recoveryPassword !== recoveryConfirmPassword) {
      setRecoveryError("New password and confirmation do not match.");
      return;
    }

    setRecoveryBusy(true);
    try {
      const response = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: recoveryUsername,
          pin: recoveryPin,
          new_password: recoveryPassword,
          confirm_password: recoveryConfirmPassword,
        }),
      });
      const text = await response.text();
      let data: { error?: string; message?: string; success?: boolean } = {};
      try {
        const parsed: unknown = text ? JSON.parse(text) : {};
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          data = parsed as typeof data;
        }
      } catch {
        throw new Error(`The server returned an invalid response (${response.status}). Please try again.`);
      }
      if (!response.ok || !data.success) {
        throw new Error(data.error || `Unable to reset password (${response.status}).`);
      }
      setRecoverySuccess(data.message || "Password reset successfully. You can now sign in.");
      setForgotOpen(false);
      setRecoveryPin("");
      setRecoveryPassword("");
      setRecoveryConfirmPassword("");
    } catch (error) {
      setRecoveryError(error instanceof Error ? error.message : "Unable to reset password. Please try again.");
    } finally {
      setRecoveryBusy(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setSubmitting(true);

    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });

      let data: {
        success?: boolean;
        error?: string;
        role?: "admin" | "cashier";
        two_factor_required?: boolean;
        must_change_password?: boolean;
      };
      try {
        data = await res.json();
      } catch {
        setError(
          res.ok
            ? "The server returned an invalid response. Please try again."
            : `Unable to sign in right now (error ${res.status}). Please try again.`,
        );
        return;
      }

      if (data.two_factor_required) {
        router.push("/two-factor-authentication");
        return;
      }

      if (!res.ok || !data.success) {
        setError(data.error || "Login failed");
        return;
      }

      // Pick up the new session before navigating, otherwise the shell keeps
      // the pre-login (signed-out) state until a manual page refresh.
      await refresh();

      if (data.must_change_password) {
        router.push("/settings?forcePasswordChange=1");
        return;
      }

      router.push(data.role === "cashier" ? "/transactions/cash-management" : "/dashboard");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to sign in. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 text-slate-900">
      <div className="w-full max-w-md rounded-2xl border border-[#e2e8f0] bg-[#ffffff] p-8 shadow-2xl">
        <div className="mb-8 text-center">
          <p className="text-[11px] font-bold uppercase tracking-[0.42em] text-blue-600">
            OhMyGas
          </p>
          <h1 className="mt-3 text-[28px] font-bold leading-tight tracking-tight text-slate-900">
            Island Gas
            <span className="block text-[19px] font-semibold tracking-tight text-slate-600">
              LPG Store
            </span>
          </h1>
          <p className="mt-3 text-[11px] font-medium uppercase tracking-[0.28em] text-slate-400">
            Point of Sale
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-slate-500">
              Username
            </label>
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="w-full rounded-lg border border-[#e2e8f0] bg-[#f8fafc] px-3.5 py-2.5 text-[15px] font-medium text-slate-900 outline-none transition focus:border-blue-600 focus:bg-white focus:ring-4 focus:ring-blue-600/10"
              autoComplete="username"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-slate-500">
              Password
            </label>
            <div className="relative">
              <input
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-lg border border-[#e2e8f0] bg-[#f8fafc] px-3.5 py-2.5 pr-16 text-[15px] font-medium text-slate-900 outline-none transition focus:border-blue-600 focus:bg-white focus:ring-4 focus:ring-blue-600/10"
                autoComplete="current-password"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] font-semibold uppercase tracking-wide text-slate-500 hover:text-blue-700"
              >
                {showPassword ? "Hide" : "Show"}
              </button>
            </div>
            <div className="mt-2 flex justify-end">
              <button type="button" onClick={openRecovery} className="text-xs font-semibold text-blue-700 transition hover:text-blue-800 hover:underline">
                Forgot Password?
              </button>
            </div>
          </div>

          {error ? (
            <p className="rounded-lg bg-red-50 px-3 py-2 text-sm font-medium text-red-600">
              {error}
            </p>
          ) : null}

          <button
            disabled={submitting}
            className="w-full rounded-lg bg-blue-600 px-4 py-3 text-[15px] font-semibold tracking-wide text-white shadow-sm shadow-blue-600/20 transition hover:bg-blue-700 disabled:opacity-60"
          >
            {submitting ? "Signing in..." : "Sign In"}
          </button>
        </form>

        {recoverySuccess ? (
          <p role="status" className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-700">
            {recoverySuccess}
          </p>
        ) : null}

        <p className="mt-7 text-center text-[11px] font-medium tracking-wide text-slate-400">
          OhMyGas POS v1.0 · Kalibo, Aklan
        </p>
      </div>

      {forgotOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
          onMouseDown={(event) => { if (event.target === event.currentTarget) closeRecovery(); }}
        >
          <section role="dialog" aria-modal="true" aria-labelledby="forgot-password-title" className="w-full max-w-md rounded-2xl border border-[#e2e8f0] bg-white p-6 shadow-2xl">
            <h2 id="forgot-password-title" className="text-xl font-semibold text-slate-900">Reset Administrator Password</h2>
            <p className="mt-2 rounded-lg bg-blue-50 px-3 py-2 text-sm leading-5 text-blue-900">
              Password self-reset is restricted to Administrator accounts. Cashiers should request a password reset from an Administrator.
            </p>
            <form onSubmit={handlePasswordRecovery} className="mt-5 space-y-4">
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-500">
                Admin Username
                <input required autoComplete="username" value={recoveryUsername} onChange={(event) => setRecoveryUsername(event.target.value)} className="mt-1.5 w-full rounded-lg border border-[#e2e8f0] bg-[#f8fafc] px-3.5 py-2.5 text-sm font-medium normal-case tracking-normal text-slate-900 outline-none focus:border-blue-600 focus:bg-white focus:ring-4 focus:ring-blue-600/10" />
              </label>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-500">
                6-Digit Administrator PIN
                <input required type="password" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" value={recoveryPin} onChange={(event) => setRecoveryPin(event.target.value.replace(/\D/g, "").slice(0, 6))} className="mt-1.5 w-full rounded-lg border border-[#e2e8f0] bg-[#f8fafc] px-3.5 py-2.5 text-sm font-medium tracking-[0.35em] text-slate-900 outline-none focus:border-blue-600 focus:bg-white focus:ring-4 focus:ring-blue-600/10" />
              </label>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-500">
                New Password
                <span className="relative mt-1.5 block">
                  <input required minLength={8} type={showRecoveryPassword ? "text" : "password"} autoComplete="new-password" value={recoveryPassword} onChange={(event) => setRecoveryPassword(event.target.value)} className="w-full rounded-lg border border-[#e2e8f0] bg-[#f8fafc] px-3.5 py-2.5 pr-16 text-sm font-medium normal-case tracking-normal text-slate-900 outline-none focus:border-blue-600 focus:bg-white focus:ring-4 focus:ring-blue-600/10" />
                  <button type="button" onClick={() => setShowRecoveryPassword((show) => !show)} className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] font-semibold uppercase text-slate-500 hover:text-blue-700">{showRecoveryPassword ? "Hide" : "Show"}</button>
                </span>
              </label>
              <label className="block text-xs font-semibold uppercase tracking-wide text-slate-500">
                Confirm New Password
                <input required minLength={8} type="password" autoComplete="new-password" value={recoveryConfirmPassword} onChange={(event) => setRecoveryConfirmPassword(event.target.value)} className="mt-1.5 w-full rounded-lg border border-[#e2e8f0] bg-[#f8fafc] px-3.5 py-2.5 text-sm font-medium normal-case tracking-normal text-slate-900 outline-none focus:border-blue-600 focus:bg-white focus:ring-4 focus:ring-blue-600/10" />
              </label>
              {recoveryError ? <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm font-medium text-red-700">{recoveryError}</p> : null}
              <div className="flex justify-end gap-3 border-t border-[#e2e8f0] pt-4">
                <button type="button" onClick={closeRecovery} disabled={recoveryBusy} className="rounded-lg border border-[#e2e8f0] px-4 py-2 text-sm font-semibold text-slate-600 transition hover:bg-slate-50 disabled:opacity-50">Cancel</button>
                <button type="submit" disabled={recoveryBusy} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:opacity-60">{recoveryBusy ? "Resetting..." : "Reset Password"}</button>
              </div>
            </form>
          </section>
        </div>
      ) : null}
    </div>
  );
}
