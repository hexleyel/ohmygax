"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useSession } from "@/context/SessionContext";
import { getSettings, updateSettings } from "@/utils/api-services/settingsService";
import { DEFAULT_SETTINGS } from "@/lib/defaultSettings";
import ConfirmDialog from "@/components/ConfirmDialog";
import { changeOwnPassword } from "@/utils/api-services/userService";
import { formatDateMDY, formatDateTimeMDY } from "@/lib/format";

function SettingsPageInner() {
  const { user, refresh } = useSession();
  const router = useRouter();
  const searchParams = useSearchParams();
  const forcePasswordChange = searchParams.get("forcePasswordChange") === "1";

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [pwError, setPwError] = useState("");
  const [pwSuccess, setPwSuccess] = useState("");
  const [pwConfirmOpen, setPwConfirmOpen] = useState(false);
  const [pwBusy, setPwBusy] = useState(false);


  const [backupBusy, setBackupBusy] = useState(false);
  const [backupMessage, setBackupMessage] = useState("");
  const [backupError, setBackupError] = useState("");
  const [lastBackupAt, setLastBackupAt] = useState("");
  const [restoreFile, setRestoreFile] = useState<File | null>(null);

  const [settings, setSettings] = useState<Record<string, string>>({ ...DEFAULT_SETTINGS });
  const [settingsDraft, setSettingsDraft] = useState<Record<string, string>>({ ...DEFAULT_SETTINGS });
  const [settingsConfirmOpen, setSettingsConfirmOpen] = useState(false);
  const [settingsSaveBusy, setSettingsSaveBusy] = useState(false);
  const [settingsSaveError, setSettingsSaveError] = useState("");
  const [settingsSaveSuccess, setSettingsSaveSuccess] = useState("");
  const [displayDateTime, setDisplayDateTime] = useState("");
  const [displayBuildDate, setDisplayBuildDate] = useState("");
  const [voidPin, setVoidPin] = useState("");
  const [voidPinConfigured, setVoidPinConfigured] = useState(false);
  const [voidPinMessage, setVoidPinMessage] = useState("");
  const [voidPinBusy, setVoidPinBusy] = useState(false);
  const [recoveryQuestion, setRecoveryQuestion] = useState("");
  const [recoveryAnswer, setRecoveryAnswer] = useState("");
  const [recoveryQuestionBusy, setRecoveryQuestionBusy] = useState(false);
  const [recoveryQuestionMessage, setRecoveryQuestionMessage] = useState("");
  const [recoveryQuestionError, setRecoveryQuestionError] = useState("");

  const isAdmin = user?.role === "admin";

  async function loadAll() {
    let safeSettings = { ...DEFAULT_SETTINGS };
    try {
      const result: unknown = await getSettings();
      if (result && typeof result === "object" && !Array.isArray(result)) {
        safeSettings = {
          ...DEFAULT_SETTINGS,
          ...Object.fromEntries(
            Object.entries(result)
              .filter(([key]) => key !== "default_markup_pct")
              .map(([key, value]) => [key, String(value ?? "")]),
          ),
        };
      }
    } catch (error) {
      console.error("Unable to load settings; using defaults.", error);
    }
    setSettings(safeSettings);
    setSettingsDraft(safeSettings);

    if (isAdmin) {
      try {
        const response = await fetch("/api/auth/recovery-question", { cache: "no-store" });
        const profile = await response.json();
        if (response.ok) setRecoveryQuestion(typeof profile.question === "string" ? profile.question : "");
      } catch {
        setRecoveryQuestion("");
      }
      try {
        const pinStatus = await fetch("/api/settings/void-pin").then((response) => response.json());
        setVoidPinConfigured(Boolean(pinStatus.configured));
      } catch {
        setVoidPinConfigured(false);
      }
    }
  }

  useEffect(() => {
    loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin]);

  useEffect(() => {
    const now = new Date();
    setDisplayDateTime(formatDateTimeMDY(now));
    setDisplayBuildDate(formatDateMDY(now));
  }, []);

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setPwError("");
    setPwSuccess("");
    if (!currentPassword) {
      setPwError("Enter your current password.");
      return;
    }
    if (newPassword.length < 8) {
      setPwError("New password must be at least 8 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwError("New passwords do not match");
      return;
    }
    if (forcePasswordChange) {
      await confirmPasswordChange();
      return;
    }
    setPwConfirmOpen(true);
  }

  async function confirmPasswordChange() {
    setPwBusy(true);
    setPwError("");
    try {
      await changeOwnPassword(currentPassword, newPassword);
      setPwSuccess("Password updated.");
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPwConfirmOpen(false);
      await refresh();
      if (forcePasswordChange) {
        router.refresh();
        router.replace(user?.role === "cashier" ? "/transactions/cash-management" : "/dashboard");
      }
    } catch (err) {
      setPwError(err instanceof Error ? err.message : "Failed to change password");
    } finally {
      setPwBusy(false);
    }
  }

  async function saveRecoveryQuestion(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setRecoveryQuestionError("");
    setRecoveryQuestionMessage("");
    if (!recoveryQuestion.trim() || !recoveryAnswer.trim()) {
      setRecoveryQuestionError("Enter both a recovery question and its answer.");
      return;
    }
    setRecoveryQuestionBusy(true);
    try {
      const response = await fetch("/api/auth/recovery-question", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: recoveryQuestion, answer: recoveryAnswer }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Could not save recovery settings.");
      setRecoveryQuestion(data.question || recoveryQuestion.trim());
      setRecoveryAnswer("");
      setRecoveryQuestionMessage("Recovery question saved to your Administrator account. The answer is stored securely.");
    } catch (error) {
      setRecoveryQuestionError(error instanceof Error ? error.message : "Could not save recovery settings.");
    } finally {
      setRecoveryQuestionBusy(false);
    }
  }

  useEffect(() => {
    if (!pwSuccess) return;
    const timeout = window.setTimeout(() => setPwSuccess(""), 4000);
    return () => window.clearTimeout(timeout);
  }, [pwSuccess]);

  useEffect(() => {
    if (!settingsSaveSuccess) return;
    const timeout = window.setTimeout(() => setSettingsSaveSuccess(""), 4000);
    return () => window.clearTimeout(timeout);
  }, [settingsSaveSuccess]);

  async function handleBackupNow() {
    setBackupBusy(true);
    setBackupError("");
    setBackupMessage("");
    try {
      const res = await fetch("/api/backup");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Backup failed");

      // Hand the snapshot to the browser as a download.
      const blob = new Blob([JSON.stringify(data, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
      a.href = url;
      a.download = `ohmygas-backup-${stamp}.json`;
      a.click();
      URL.revokeObjectURL(url);

      setLastBackupAt(formatDateTimeMDY(new Date()));
      setBackupMessage("Backup downloaded.");
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : "Backup failed");
    } finally {
      setBackupBusy(false);
    }
  }

  async function handleRestore() {
    if (!restoreFile) return;
    setBackupBusy(true);
    setBackupError("");
    setBackupMessage("");
    try {
      const text = await restoreFile.text();
      const res = await fetch("/api/backup/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: text,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Restore failed");
      setBackupMessage("Backup restored. Reloading…");
      setRestoreFile(null);
      setTimeout(() => window.location.reload(), 1200);
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : "Restore failed");
      setRestoreFile(null);
    } finally {
      setBackupBusy(false);
    }
  }

  function handleSaveSettings() {
    setSettingsSaveError("");
    setSettingsConfirmOpen(true);
  }

  async function confirmSaveSettings() {
    setSettingsSaveBusy(true);
    setSettingsSaveError("");
    try {
      const settingsToSave = Object.fromEntries(
        Object.entries(settingsDraft).filter(([key]) => !["default_markup_pct", "bulk_discount_threshold", "bulk_discount_rate", "senior_discount_rate"].includes(key)),
      );
      const result: unknown = await updateSettings(settingsToSave);
      const savedSettings = result && typeof result === "object" && !Array.isArray(result)
        ? {
            ...DEFAULT_SETTINGS,
            ...Object.fromEntries(
              Object.entries(result)
                .filter(([key]) => key !== "default_markup_pct")
                .map(([key, value]) => [key, String(value ?? "")]),
            ),
          }
        : { ...settingsDraft };
      setSettings(savedSettings);
      setSettingsDraft(savedSettings);
      setSettingsConfirmOpen(false);
      setSettingsSaveSuccess("Settings saved successfully.");
    } catch (error) {
      setSettingsSaveError(error instanceof Error ? error.message : "Failed to save settings.");
    } finally {
      setSettingsSaveBusy(false);
    }
  }

  async function saveVoidPin() {
    setVoidPinMessage("");
    if (!/^\d{6}$/.test(voidPin)) {
      setVoidPinMessage("Enter exactly 6 digits.");
      return;
    }
    setVoidPinBusy(true);
    try {
      const response = await fetch("/api/settings/void-pin", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: voidPin }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not save the PIN.");
      setVoidPin("");
      setVoidPinConfigured(true);
      setVoidPinMessage("Administrator void PIN saved.");
    } catch (error) {
      setVoidPinMessage(error instanceof Error ? error.message : "Could not save the PIN.");
    } finally {
      setVoidPinBusy(false);
    }
  }

  if (forcePasswordChange) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6 text-slate-900">
        <div className="w-full max-w-md rounded-2xl border border-blue-600/40 bg-[#ffffff] p-6">
          <p className="mb-1 text-sm uppercase tracking-[0.3em] text-blue-600">
            Action Required
          </p>
          <h1 className="mb-4 text-xl font-semibold">Set a New Password</h1>
          <p className="mb-4 text-sm text-slate-500">
            You are using a default password. Please set a new one before continuing.
          </p>
          <PasswordForm
            currentPassword={currentPassword}
            newPassword={newPassword}
            confirmPassword={confirmPassword}
            setCurrentPassword={setCurrentPassword}
            setNewPassword={setNewPassword}
            setConfirmPassword={setConfirmPassword}
            error={pwError}
            success=""
            onSubmit={handleChangePassword}
            submitLabel="Set Password & Continue"
            busy={pwBusy}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 p-6 text-slate-900">
      <div className="mb-6">
        <p className="text-sm uppercase tracking-[0.3em] text-blue-600">Settings</p>
        <h1 className="text-3xl font-semibold uppercase">Settings &amp; Security</h1>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="flex flex-col rounded-2xl border border-[#e2e8f0] bg-[#ffffff] p-5">
          <p className="mb-4 text-sm font-semibold uppercase tracking-wide text-slate-600">
            My Account — Change Password
          </p>
          <PasswordForm
            currentPassword={currentPassword}
            newPassword={newPassword}
            confirmPassword={confirmPassword}
            setCurrentPassword={setCurrentPassword}
            setNewPassword={setNewPassword}
            setConfirmPassword={setConfirmPassword}
            error={pwError}
            success=""
            onSubmit={handleChangePassword}
            submitLabel="Update Password"
          />
        </div>

        {isAdmin ? (
          <div className="flex flex-col rounded-2xl border border-[#e2e8f0] bg-[#ffffff] p-5">
            <h2 className="mb-1 text-sm font-semibold uppercase tracking-wide text-slate-600">My Recovery Question</h2>
            <p className="mb-4 text-xs leading-5 text-slate-500">This recovery information belongs only to your Administrator account. Enter the answer again whenever you update it; saved answers are never displayed.</p>
            <form onSubmit={saveRecoveryQuestion} className="flex flex-1 flex-col gap-3">
              <label className="block text-xs font-medium text-slate-500">
                Security Question
                <input maxLength={255} required value={recoveryQuestion} onChange={(event) => setRecoveryQuestion(event.target.value)} placeholder="Enter a question only you can answer" className="mt-1.5 w-full rounded-lg border border-[#e2e8f0] bg-[#f1f5f9] px-3 py-2 text-sm text-slate-900" />
              </label>
              <label className="block text-xs font-medium text-slate-500">
                Security Answer
                <input maxLength={255} required type="password" autoComplete="off" value={recoveryAnswer} onChange={(event) => setRecoveryAnswer(event.target.value)} placeholder="Enter or update your answer" className="mt-1.5 w-full rounded-lg border border-[#e2e8f0] bg-[#f1f5f9] px-3 py-2 text-sm text-slate-900" />
              </label>
              {recoveryQuestionError ? <p role="alert" className="text-sm text-red-600">{recoveryQuestionError}</p> : null}
              {recoveryQuestionMessage ? <p role="status" className="text-sm text-emerald-700">{recoveryQuestionMessage}</p> : null}
              <div className="mt-auto flex justify-end pt-2">
                <button type="submit" disabled={recoveryQuestionBusy} className="rounded-lg border border-[#e2e8f0] px-3 py-2 text-xs font-semibold text-slate-700 transition hover:border-blue-600 hover:text-blue-700 disabled:opacity-50">{recoveryQuestionBusy ? "Saving..." : "Save Recovery Question"}</button>
              </div>
            </form>
          </div>
        ) : null}

        {isAdmin ? (
        <div className="rounded-2xl border border-[#e2e8f0] bg-[#ffffff] p-5 lg:col-span-2">
            <div className="grid gap-4 md:grid-cols-[1fr_260px]">
              <div>
                <p className="mb-4 text-sm font-semibold uppercase tracking-wide text-slate-600">
                  Transaction &amp; Tax Settings
                </p>
                <div className="grid gap-3 md:grid-cols-2">
                  <SettingField
                    label="VAT Rate (%)"
                    value={settingsDraft.vat_rate}
                    onChange={(v) => setSettingsDraft({ ...settingsDraft, vat_rate: v })}
                  />
                  <SettingField
                    label="Cylinder Exchange Fee (₱)"
                    value={settingsDraft.cylinder_exchange_fee}
                    onChange={(v) => setSettingsDraft({ ...settingsDraft, cylinder_exchange_fee: v })}
                    currency
                  />
                  <SettingField
                    label="Delivery Fee (₱ per LPG unit)"
                    value={settingsDraft.delivery_fee_per_unit}
                    onChange={(v) => setSettingsDraft({ ...settingsDraft, delivery_fee_per_unit: v })}
                    currency
                  />
                </div>
                <button
                  type="button"
                  onClick={handleSaveSettings}
                  className="mt-4 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-700"
                >
                  Save Settings
                </button>
                {settingsSaveError ? <p role="alert" className="mt-2 text-sm text-red-600">{settingsSaveError}</p> : null}
              </div>
              <div className="rounded-lg border border-dashed border-[#e2e8f0] p-3 text-xs text-slate-500">
                <p className="mb-2 font-semibold uppercase text-slate-600">Current Values</p>
                <p>CURRENT VAT · {settings.vat_rate}%</p>
                <p>CYLINDER EXCHANGE FEE · ₱{settings.cylinder_exchange_fee}</p>
                <p>DELIVERY FEE · ₱{settings.delivery_fee_per_unit} per LPG unit</p>
              </div>
            </div>
          </div>
        ) : null}

        {isAdmin ? (
          <div className="rounded-2xl border border-[#e2e8f0] bg-white p-5 lg:col-span-2">
            <p className="text-sm font-semibold uppercase tracking-wide text-slate-600">POS Void Authorization</p>
            <p className="mt-2 text-sm text-slate-500">Set a 6-digit administrator PIN. Cashiers must enter it before removing a cart item. {voidPinConfigured ? "A PIN is currently configured." : "No PIN is configured yet."}</p>
            <div className="mt-3 flex max-w-lg gap-3">
              <input type="password" inputMode="numeric" pattern="[0-9]*" maxLength={6} autoComplete="new-password" aria-label="New 6-digit administrator void PIN" placeholder="6-digit PIN" value={voidPin} onChange={(event) => setVoidPin(event.target.value.replace(/\D/g, "").slice(0, 6))} className="h-12 min-w-0 flex-1 rounded-lg border border-[#e2e8f0] px-4 text-center tracking-[0.4em]" />
              <button type="button" disabled={voidPin.length !== 6 || voidPinBusy} onClick={saveVoidPin} className="rounded-lg bg-blue-600 px-5 py-3 text-sm font-semibold text-white disabled:opacity-50">{voidPinBusy ? "Saving…" : "Save PIN"}</button>
            </div>
            {voidPinMessage ? <p role="status" className="mt-2 text-sm text-slate-600">{voidPinMessage}</p> : null}
          </div>
        ) : null}

        <div className="rounded-2xl border border-[#e2e8f0] bg-[#ffffff] p-5">
          <p className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-600">
            Date &amp; Time
          </p>
          <p className="text-lg">{displayDateTime}</p>
        </div>

        <div className="rounded-2xl border border-[#e2e8f0] bg-[#ffffff] p-5">
          <p className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-600">
            Auto Backup &amp; Restore
          </p>
          {backupMessage ? (
            <p className="mb-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
              {backupMessage}
            </p>
          ) : null}
          {backupError ? (
            <p className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {backupError}
            </p>
          ) : null}

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleBackupNow}
              disabled={backupBusy}
              className="rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white transition hover:bg-blue-700 disabled:opacity-60"
            >
              {backupBusy ? "Working…" : "Backup Now"}
            </button>
            <label className="cursor-pointer rounded-lg border border-[#e2e8f0] px-3 py-2 text-xs font-semibold text-slate-600 transition hover:border-red-500 hover:text-red-600">
              Restore Backup
              <input
                type="file"
                accept="application/json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) setRestoreFile(file);
                  e.target.value = "";
                }}
              />
            </label>
          </div>

          {lastBackupAt ? (
            <p className="mt-3 text-xs text-slate-500">
              Last backup downloaded: {lastBackupAt}
            </p>
          ) : null}
        </div>

        <div className="rounded-2xl border border-[#e2e8f0] bg-[#ffffff] p-5 lg:col-span-2">
          <p className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-600">
            About OHMYGAS
          </p>
          <dl className="grid gap-2 text-sm md:grid-cols-2">
            <Row label="SYSTEM" value="OHMYGAS POS & Inventory v1.0.0" />
            <Row label="STORE" value="Island Gas LPG Store" />
            <Row label="LOCATION" value="Kalibo, Aklan" />
            <Row label="BUILD DATE" value={displayBuildDate} />
            <Row label="LICENSE" value="Single Terminal" />
          </dl>
        </div>
      </div>

      <ConfirmDialog
        open={pwConfirmOpen}
        title="Change Password?"
        message={
          <span className="block">
            Are you sure you want to change your password?
            {pwError ? <span role="alert" className="mt-2 block text-sm text-red-600">{pwError}</span> : null}
          </span>
        }
        confirmLabel="Update Password"
        cancelLabel="Cancel"
        tone="primary"
        busy={pwBusy}
        onConfirm={confirmPasswordChange}
        onCancel={() => { setPwConfirmOpen(false); setPwError(""); }}
      />
      <ConfirmDialog
        open={restoreFile !== null}
        title="Restore this backup?"
        message={
          <span>
            This <strong className="text-slate-900">replaces everything</strong>{" "}
            currently in the system with the contents of{" "}
            <strong className="text-slate-900">{restoreFile?.name}</strong>.
            Current sales, stock and accounts will be lost. Take a backup first
            if you aren&apos;t sure.
          </span>
        }
        confirmLabel="Yes, restore"
        cancelLabel="Cancel"
        tone="danger"
        busy={backupBusy}
        onConfirm={handleRestore}
        onCancel={() => setRestoreFile(null)}
      />
      <ConfirmDialog
        open={settingsConfirmOpen}
        title="Save Transaction & Tax Settings?"
        message={
          <span className="block">
            Are you sure you want to update these settings? Changes will immediately apply to calculations across the POS and Delivery modules.
            {settingsSaveError ? <span role="alert" className="mt-2 block text-red-600">{settingsSaveError}</span> : null}
          </span>
        }
        confirmLabel="Save Changes"
        cancelLabel="Cancel"
        busy={settingsSaveBusy}
        onConfirm={confirmSaveSettings}
        onCancel={() => {
          if (!settingsSaveBusy) {
            setSettingsConfirmOpen(false);
            setSettingsSaveError("");
          }
        }}
      />
      {settingsSaveSuccess ? (
        <div role="status" className="fixed right-5 top-20 z-[80] rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800 shadow-lg">
          {settingsSaveSuccess}
        </div>
      ) : null}
      {pwSuccess ? (
        <div role="status" className="fixed right-5 top-5 z-[80] rounded-xl border border-emerald-200 bg-white px-4 py-3 text-sm font-medium text-emerald-700 shadow-lg">
          {pwSuccess}
        </div>
      ) : null}
    </div>
  );
}

function PasswordForm({
  currentPassword,
  newPassword,
  confirmPassword,
  setCurrentPassword,
  setNewPassword,
  setConfirmPassword,
  error,
  success,
  onSubmit,
  submitLabel,
  busy = false,
}: {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
  setCurrentPassword: (v: string) => void;
  setNewPassword: (v: string) => void;
  setConfirmPassword: (v: string) => void;
  error: string;
  success: string;
  onSubmit: (e: React.FormEvent) => void;
  submitLabel: string;
  busy?: boolean;
}) {
  const [showPasswords, setShowPasswords] = useState(false);
  return (
    <form onSubmit={onSubmit} className="space-y-3">
      <div>
        <label htmlFor="current-password" className="block text-xs font-medium text-slate-500">Current Password</label>
        <PasswordInput id="current-password" placeholder="Enter current password" value={currentPassword} onChange={setCurrentPassword} show={showPasswords} />
      </div>
      <div>
        <label htmlFor="new-password" className="block text-xs font-medium text-slate-500">New Password</label>
        <PasswordInput id="new-password" placeholder="Enter new password" value={newPassword} onChange={setNewPassword} show={showPasswords} />
      </div>
      <div>
        <label htmlFor="confirm-new-password" className="block text-xs font-medium text-slate-500">Confirm New Password</label>
        <PasswordInput id="confirm-new-password" placeholder="Confirm new password" value={confirmPassword} onChange={setConfirmPassword} show={showPasswords} />
      </div>
      <label className="flex items-center gap-2 text-xs text-slate-500">
        <input
          type="checkbox"
          checked={showPasswords}
          onChange={(e) => setShowPasswords(e.target.checked)}
        />
        Show password
      </label>
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
      {success ? <p className="text-sm text-emerald-700">{success}</p> : null}
      <button disabled={busy} className="w-full rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:cursor-wait disabled:opacity-60">
        {busy ? "Saving Password…" : submitLabel}
      </button>
    </form>
  );
}

function SettingField({
  label,
  value,
  onChange,
  currency = false,
}: {
  label: string;
  value: string | undefined;
  onChange: (v: string) => void;
  currency?: boolean;
}) {
  return (
    <div>
      <label className="mb-1 block text-xs text-slate-500">{label}</label>
      <div className={currency ? "relative" : undefined}>
        {currency ? <span aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500">₱</span> : null}
        <input
          type="number"
          min={0}
          className={`w-full rounded-lg border border-[#e2e8f0] bg-[#f1f5f9] py-2 pr-3 text-sm ${currency ? "pl-8" : "px-3"}`}
          value={value ?? ""}
          onChange={(e) => onChange(e.target.value)}
        />
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between border-b border-[#e2e8f0] pb-1">
      <dt className="text-slate-500">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

export default function SettingsPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[#f1f5f9]" />}>
      <SettingsPageInner />
    </Suspense>
  );
}

function PasswordInput({
  id,
  placeholder,
  value,
  onChange,
  show,
}: {
  id: string;
  placeholder: string;
  value: string;
  onChange: (v: string) => void;
  show: boolean;
}) {
  return (
    <input
      id={id}
      type={show ? "text" : "password"}
      placeholder={placeholder}
      className="mt-1.5 w-full rounded-lg border border-[#e2e8f0] bg-[#f1f5f9] px-3 py-2 text-sm"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}
