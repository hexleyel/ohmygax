"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import AdminOnly from "@/components/AdminOnly";
import ConfirmDialog from "@/components/ConfirmDialog";
import Pagination, { clampPage, pageSlice } from "@/components/Pagination";
import { useSession } from "@/context/SessionContext";
import { createUser, deleteUnusedUser, listUsers, resetUserPassword, updateUserStatus } from "@/utils/api-services/userService";

type UserRow = {
  user_id: number;
  username: string;
  full_name: string;
  role: "admin" | "cashier" | string;
  status: "active" | "inactive";
  must_change_password: boolean;
  hasHistory: boolean;
};
type UserStatus = "active" | "inactive";
const FULL_NAME_PATTERN = /^[\p{L} ]+$/u;
const USERNAME_HAS_LETTER = /[a-zA-Z]/;

function UserManagementPageView() {
  const { user } = useSession();
  const [users, setUsers] = useState<UserRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [filter, setFilter] = useState<"all" | UserStatus>("all");
  const [page, setPage] = useState(1);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ full_name: "", username: "", role: "cashier" });
  const [formError, setFormError] = useState("");
  const [createConfirmOpen, setCreateConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [generatedPassword, setGeneratedPassword] = useState<{ username: string; password: string } | null>(null);
  const [passwordCopyFeedback, setPasswordCopyFeedback] = useState<"" | "Copied" | "Copy failed">("");
  const passwordCopyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [resetTarget, setResetTarget] = useState<UserRow | null>(null);
  const [resetError, setResetError] = useState("");
  const [statusTarget, setStatusTarget] = useState<UserRow | null>(null);
  const [statusAction, setStatusAction] = useState<UserStatus>("inactive");
  const [adminPassword, setAdminPassword] = useState("");
  const [showAdminPassword, setShowAdminPassword] = useState(false);
  const [statusError, setStatusError] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<UserRow | null>(null);
  const [deleteError, setDeleteError] = useState("");

  async function loadUsers() {
    setLoading(true);
    setLoadError("");
    try { setUsers(await listUsers()); }
    catch (error) { setLoadError(error instanceof Error ? error.message : "Failed to load users."); }
    finally { setLoading(false); }
  }

  useEffect(() => { void loadUsers(); }, []);
  useEffect(() => () => {
    if (passwordCopyTimer.current) clearTimeout(passwordCopyTimer.current);
  }, []);

  function showPasswordCopyFeedback(feedback: "Copied" | "Copy failed") {
    setPasswordCopyFeedback(feedback);
    if (passwordCopyTimer.current) clearTimeout(passwordCopyTimer.current);
    passwordCopyTimer.current = setTimeout(() => {
      setPasswordCopyFeedback("");
      passwordCopyTimer.current = null;
    }, 1800);
  }

  function resetPasswordCopyFeedback() {
    if (passwordCopyTimer.current) clearTimeout(passwordCopyTimer.current);
    passwordCopyTimer.current = null;
    setPasswordCopyFeedback("");
  }

  function copyPasswordFallback(password: string) {
    const textarea = document.createElement("textarea");
    textarea.value = password;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    try {
      textarea.select();
      return document.execCommand("copy");
    } finally {
      document.body.removeChild(textarea);
    }
  }

  async function copyGeneratedPassword() {
    if (!generatedPassword) return;
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(generatedPassword.password);
      else if (!copyPasswordFallback(generatedPassword.password)) throw new Error("Clipboard copy failed.");
      showPasswordCopyFeedback("Copied");
    } catch {
      try {
        if (copyPasswordFallback(generatedPassword.password)) showPasswordCopyFeedback("Copied");
        else showPasswordCopyFeedback("Copy failed");
      } catch {
        showPasswordCopyFeedback("Copy failed");
      }
    }
  }

  const visibleUsers = useMemo(() => users.filter((row) => filter === "all" || row.status === filter), [users, filter]);
  const currentPage = clampPage(page, visibleUsers.length, 8);
  const pagedUsers = pageSlice(visibleUsers, currentPage, 8);

  function closeForm() {
    setShowForm(false);
    setForm({ full_name: "", username: "", role: "cashier" });
    setFormError("");
  }

  function requestCreateUser(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError("");
    if (!form.full_name.trim() || !form.username.trim()) {
      setFormError("Enter both a full name and username.");
      return;
    }
    if (!FULL_NAME_PATTERN.test(form.full_name.trim())) {
      setFormError("Full name can contain letters and spaces only.");
      return;
    }
    if (!USERNAME_HAS_LETTER.test(form.username.trim())) {
      setFormError("Username must include at least one letter.");
      return;
    }
    setCreateConfirmOpen(true);
  }

  async function saveUser() {
    setCreateConfirmOpen(false);
    setBusy(true);
    try {
      const result = await createUser({ ...form, full_name: form.full_name.trim(), username: form.username.trim() });
      resetPasswordCopyFeedback();
      setGeneratedPassword({ username: result.username, password: result.default_password });
      setMessage(`Account for ${result.full_name} created successfully.`);
      closeForm();
      await loadUsers();
    } catch (error) { setFormError(error instanceof Error ? error.message : "Failed to create user account."); }
    finally { setBusy(false); }
  }

  async function confirmResetPassword() {
    if (!resetTarget) return;
    setBusy(true);
    setMessage("");
    setResetError("");
    try {
      const result = await resetUserPassword(resetTarget.user_id);
      resetPasswordCopyFeedback();
      setGeneratedPassword({ username: resetTarget.username, password: result.default_password });
      setMessage(`Password reset for ${resetTarget.full_name} (@${resetTarget.username}).`);
      setResetTarget(null);
      await loadUsers();
    } catch (error) { setResetError(error instanceof Error ? error.message : "Failed to reset password."); }
    finally { setBusy(false); }
  }

  function requestPasswordReset(row: UserRow) {
    setResetError("");
    setMessage("");
    resetPasswordCopyFeedback();
    setGeneratedPassword(null);
    setResetTarget(row);
  }

  async function confirmStatus() {
    if (!statusTarget) return;
    setBusy(true);
    setStatusError("");
    try {
      await updateUserStatus(statusTarget.user_id, statusAction, adminPassword);
      setStatusTarget(null);
      setAdminPassword("");
      setShowAdminPassword(false);
      setMessage(statusAction === "active" ? "Account reactivated successfully." : "Account deactivated successfully.");
      await loadUsers();
    } catch (error) { setStatusError(error instanceof Error ? error.message : "Failed to update account status."); }
    finally { setBusy(false); }
  }

  async function removeUser() {
    if (!deleteTarget) return;
    setBusy(true);
    setDeleteError("");
    try {
      await deleteUnusedUser(deleteTarget.user_id);
      setDeleteTarget(null);
      setMessage("Unused account permanently removed.");
      await loadUsers();
    } catch (error) { setDeleteError(error instanceof Error ? error.message : "Failed to remove user account."); }
    finally { setBusy(false); }
  }

  return <AdminOnly>
    <div className="min-h-screen bg-slate-50 p-6 text-slate-900">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div><p className="text-sm uppercase tracking-[0.3em] text-blue-600">File Maintenance</p><h1 className="text-3xl font-semibold uppercase">User Management</h1><p className="mt-1 text-sm text-slate-500">{users.length} USER ACCOUNTS</p></div>
        <div className="flex gap-2">
          {!showForm ? <select aria-label="Filter users" value={filter} onChange={(event) => { setFilter(event.target.value as typeof filter); setPage(1); }} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700">
            <option value="all">All Users</option><option value="active">Active Users</option><option value="inactive">Inactive Users</option>
          </select> : null}
          <button type="button" onClick={() => showForm ? closeForm() : (setShowForm(true), setMessage(""), setGeneratedPassword(null))} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700">{showForm ? "Close Form" : "+ New User"}</button>
        </div>
      </header>
      {message ? <p role="status" className="mb-4 rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{message}</p> : null}
      {loadError ? <p role="alert" className="mb-4 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{loadError}</p> : null}
      {generatedPassword ? <div className="mb-4 rounded-xl border border-blue-200 bg-blue-50 p-4 text-sm"><p className="font-semibold text-blue-800">Default password for {generatedPassword.username}</p><div className="mt-1 flex flex-wrap items-center gap-2"><p className="font-mono text-lg">{generatedPassword.password}</p><button type="button" onClick={() => void copyGeneratedPassword()} className="rounded-md border border-blue-300 bg-white px-2.5 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-100">{passwordCopyFeedback || "Copy"}</button></div><p className="mt-1 text-xs text-slate-600">Write this down now; it will not be shown again.</p><button type="button" onClick={() => { resetPasswordCopyFeedback(); setGeneratedPassword(null); }} className="mt-2 text-xs underline">Dismiss</button></div> : null}

      {showForm ? <form onSubmit={requestCreateUser} className="mb-6 rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-slate-600">New User</h2>
        <div className="grid gap-3 md:grid-cols-3">
          <input autoFocus required maxLength={120} placeholder="Full name" value={form.full_name} onChange={(event) => setForm({ ...form, full_name: event.target.value.replace(/[^\p{L} ]/gu, "") })} className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm" />
          <input required maxLength={80} placeholder="Username" value={form.username} onChange={(event) => setForm({ ...form, username: event.target.value })} aria-invalid={Boolean(form.username.trim()) && !USERNAME_HAS_LETTER.test(form.username.trim())} className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm" />
          <select value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value })} className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm"><option value="cashier">Cashier</option><option value="admin">Administrator</option></select>
        </div>
        {form.username.trim() && !USERNAME_HAS_LETTER.test(form.username.trim()) ? <p className="mt-2 text-sm text-red-600">Username must include at least one letter.</p> : null}
        {formError ? <p role="alert" className="mt-3 text-sm text-red-600">{formError}</p> : null}
        <div className="mt-4 flex gap-2"><button disabled={busy} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{busy ? "Creating…" : "Create Account"}</button><button type="button" disabled={busy} onClick={closeForm} className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-600">Cancel</button></div>
      </form> : null}

      {!showForm ? <>
        <section className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
          <table className="min-w-full text-left text-sm"><thead className="bg-slate-100 text-slate-500"><tr><th className="px-4 py-3">User</th><th className="px-4 py-3">Role</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Actions</th></tr></thead>
            <tbody>{loading ? <tr><td colSpan={4} className="px-4 py-8 text-center text-slate-500">Loading users…</td></tr> : pagedUsers.length === 0 ? <tr><td colSpan={4} className="px-4 py-8 text-center text-slate-500">No users in this status.</td></tr> : pagedUsers.map((row) => <tr key={row.user_id} className="border-t border-slate-100"><td className="px-4 py-3"><p className="font-medium text-slate-900">{row.full_name}</p><p className="text-xs text-slate-500">@{row.username}{row.must_change_password ? " · Must change password" : ""}</p></td><td className="px-4 py-3"><span className="rounded-full bg-blue-50 px-2.5 py-1 text-xs font-semibold uppercase text-blue-700">{row.role === "admin" ? "Administrator" : row.role}</span></td><td className="px-4 py-3"><span className={`rounded-full px-2.5 py-1 text-xs font-semibold uppercase ${row.status === "active" ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}`}>{row.status}</span></td><td className="px-4 py-3"><div className="flex flex-wrap gap-2"><button type="button" disabled={busy} onClick={() => requestPasswordReset(row)} className="rounded-md border border-slate-200 px-3 py-1.5 text-xs text-slate-600 hover:border-blue-500 disabled:opacity-50">Reset Password</button><button type="button" disabled={busy || (row.status === "active" && row.user_id === user?.user_id)} title={row.user_id === user?.user_id ? "You cannot deactivate your own account" : undefined} onClick={() => { setStatusError(""); setAdminPassword(""); setStatusAction(row.status === "active" ? "inactive" : "active"); setStatusTarget(row); }} className={`rounded-md border px-3 py-1.5 text-xs font-semibold disabled:opacity-50 ${row.status === "active" ? "border-rose-200 text-rose-700" : "border-emerald-200 text-emerald-700"}`}>{row.status === "active" ? "Deactivate" : "Reactivate"}</button>{!row.hasHistory ? <button type="button" disabled={busy || row.user_id === user?.user_id} onClick={() => { setDeleteError(""); setDeleteTarget(row); }} className="rounded-md border border-rose-200 px-3 py-1.5 text-xs font-semibold text-rose-700 disabled:opacity-50">Remove</button> : null}</div></td></tr>)}</tbody>
          </table>
        </section>
        {visibleUsers.length > 0 ? <Pagination page={currentPage} total={visibleUsers.length} size={8} onChange={setPage} label="users" /> : null}
      </> : null}

      <ConfirmDialog open={createConfirmOpen} title="Create User Account?" message={`Create an account for ${form.full_name.trim()} (${form.username.trim()})?`} confirmLabel="Create Account" cancelLabel="Go back" busy={busy} onConfirm={() => void saveUser()} onCancel={() => setCreateConfirmOpen(false)} />
      <ConfirmDialog open={resetTarget !== null} title="Reset User Password?" message={<div className="space-y-2"><p>Reset the password for <strong>{resetTarget?.full_name}</strong> (@{resetTarget?.username})?</p><p className="text-sm text-slate-600">Role: {resetTarget?.role === "admin" ? "Administrator (ADMIN)" : `${resetTarget?.role} (${resetTarget?.role.toUpperCase()})`}. A new temporary password will be generated.</p>{resetError ? <p role="alert" className="text-sm text-red-600">{resetError}</p> : null}</div>} confirmLabel="Confirm Reset" cancelLabel="Cancel" busy={busy} onConfirm={() => void confirmResetPassword()} onCancel={() => { if (!busy) { setResetTarget(null); setResetError(""); } }} />
      <ConfirmDialog open={statusTarget !== null} title={`${statusAction === "active" ? "Reactivate" : "Deactivate"} ${statusTarget?.full_name ?? "this user"}?`} message={<div className="space-y-3"><p>{statusAction === "active" ? "This will restore this user's access." : "They will no longer be able to log in; historical records remain available."} Enter your administrator password to confirm.</p><label className="block text-xs font-semibold uppercase text-slate-500">Administrator Password<input type={showAdminPassword ? "text" : "password"} autoComplete="current-password" value={adminPassword} onChange={(event) => setAdminPassword(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm normal-case" /></label><button type="button" onClick={() => setShowAdminPassword(!showAdminPassword)} className="text-xs text-slate-500 underline">{showAdminPassword ? "Hide" : "Show"} password</button>{statusError ? <p role="alert" className="text-sm text-red-600">{statusError}</p> : null}</div>} confirmLabel={statusAction === "active" ? "Reactivate" : "Deactivate"} cancelLabel="Cancel" tone={statusAction === "active" ? "primary" : "danger"} busy={busy} confirmDisabled={!adminPassword} onConfirm={() => void confirmStatus()} onCancel={() => { setStatusTarget(null); setAdminPassword(""); setStatusError(""); }} />
      <ConfirmDialog open={deleteTarget !== null} title={`Permanently remove ${deleteTarget?.full_name ?? "this account"}?`} message={<span>This permanently deletes an account with no linked history.{deleteError ? <span role="alert" className="mt-2 block text-red-600">{deleteError}</span> : null}</span>} confirmLabel="Remove Account" cancelLabel="Cancel" tone="danger" busy={busy} onConfirm={() => void removeUser()} onCancel={() => setDeleteTarget(null)} />
    </div>
  </AdminOnly>;
}

export default function UserManagementPage() { return <UserManagementPageView />; }
