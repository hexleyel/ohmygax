"use client";

import { useEffect, useMemo, useState } from "react";
import AdminOnly from "@/components/AdminOnly";
import ConfirmDialog from "@/components/ConfirmDialog";
import CurrencyInput from "@/components/CurrencyInput";
import Pagination, { clampPage, pageSlice } from "@/components/Pagination";
import { isLettersAndSpaces } from "@/lib/formValidation";

export type MaintenanceField = {
  key: string;
  label: string;
  type?: "text" | "number" | "select" | "textarea";
  required?: boolean;
  disabledOnEdit?: boolean;
  min?: number;
  max?: number;
  maxLength?: number;
  step?: number;
  currency?: boolean;
  currencyWhen?: string;
  lettersOnly?: boolean;
  options?: { value: string; label: string }[];
};
export type MaintenanceCatalogConfig = {
  title: string;
  singular: string;
  endpoint: string;
  idKey: string;
  fields: MaintenanceField[];
  columns: { key: string; label: string }[];
  pageSize?: number;
};
type Row = Record<string, unknown>;

const inputClass = "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100";

async function responseData(response: Response) {
  const text = await response.text();
  try { return text ? JSON.parse(text) : {}; } catch { return { error: text || "Invalid server response." }; }
}

export default function MaintenanceCatalog({ config }: { config: MaintenanceCatalogConfig }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [archiveView, setArchiveView] = useState(false);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Row | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [saveConfirmOpen, setSaveConfirmOpen] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<Row | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<Row | null>(null);

  async function load(archived = archiveView) {
    setLoading(true);
    try {
      const response = await fetch(`${config.endpoint}?status=${archived ? "ARCHIVED" : "ACTIVE"}`);
      const data = await responseData(response);
      if (!response.ok) throw new Error(data.error || `Failed to load ${config.title.toLowerCase()}.`);
      setRows(Array.isArray(data) ? data : []);
    } catch (err) { setError(err instanceof Error ? err.message : "Failed to load records."); }
    finally { setLoading(false); }
  }

  useEffect(() => { void load(false); /* initial active view */ }, [config.endpoint]);

  function startCreate() {
    setEditing(null);
    setValues(Object.fromEntries(config.fields.map((field) => [field.key, field.options?.[0]?.value ?? ""])));
    setError(""); setSuccess(""); setFormOpen(true);
  }
  function startEdit(row: Row) {
    setEditing(row);
    setValues(Object.fromEntries(config.fields.map((field) => [field.key, field.maxLength ? String(row[field.key] ?? "").slice(0, field.maxLength) : String(row[field.key] ?? "")] )));
    setError(""); setSuccess(""); setFormOpen(true);
  }
  function closeForm() { setFormOpen(false); setEditing(null); setValues({}); setError(""); }

  function requestSave(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const lettersOnlyField = config.fields.find((field) => field.lettersOnly);
    if (lettersOnlyField && !isLettersAndSpaces(values[lettersOnlyField.key] ?? "")) {
      setError(`${lettersOnlyField.label} must contain letters only.`);
      return;
    }
    setSaveConfirmOpen(true);
  }

  async function save() {
    setBusy(true); setError(""); setSuccess("");
    try {
      const payload: Record<string, unknown> = { ...values };
      for (const field of config.fields) if (field.type === "number") payload[field.key] = values[field.key] === "" ? null : Number(values[field.key]);
      const id = editing?.[config.idKey];
      const response = await fetch(id ? `${config.endpoint}/${id}` : config.endpoint, {
        method: id ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await responseData(response);
      if (!response.ok) throw new Error(data.error || `Failed to save ${config.singular.toLowerCase()}.`);
      setSaveConfirmOpen(false);
      closeForm();
      setSuccess(`${config.singular} ${id ? "updated" : "created"} successfully.`);
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : `Failed to save ${config.singular.toLowerCase()}.`); }
    finally { setBusy(false); }
  }

  async function changeStatus(row: Row, restore: boolean) {
    setBusy(true); setError(""); setSuccess("");
    try {
      const response = await fetch(`${config.endpoint}/${row[config.idKey]}`, { method: restore ? "PUT" : "DELETE" });
      const data = await responseData(response);
      if (!response.ok) throw new Error(data.error || `Failed to ${restore ? "restore" : "archive"} ${config.singular.toLowerCase()}.`);
      setSuccess(`${config.singular} ${restore ? "restored" : "archived"}.`);
      if (!restore) setArchiveTarget(null);
      else setRestoreTarget(null);
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : "Unable to update status."); }
    finally { setBusy(false); }
  }

  const visibleRows = useMemo(() => {
    const term = search.trim().toLowerCase();
    return term ? rows.filter((row) => config.columns.some((column) => String(row[column.key] ?? "").toLowerCase().includes(term))) : rows;
  }, [rows, search, config.columns]);
  const currentPage = config.pageSize ? clampPage(page, visibleRows.length, config.pageSize) : 1;
  const displayedRows = config.pageSize ? pageSlice(visibleRows, currentPage, config.pageSize) : visibleRows;

  return <AdminOnly>
    <div className="min-h-screen bg-slate-50 p-6 text-slate-900">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div><p className="text-sm uppercase tracking-[0.3em] text-blue-600">File Maintenance</p><h1 className="text-3xl font-semibold uppercase">{config.title}</h1><p className="mt-1 text-sm text-slate-500">{rows.length} {archiveView ? "ARCHIVED" : "ACTIVE"} RECORDS</p></div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => { const next = !archiveView; setArchiveView(next); setPage(1); setError(""); void load(next); }} className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-600 hover:border-blue-600 hover:text-blue-700">{archiveView ? "View Active" : "View Archive"}</button>
      {!archiveView ? <button type="button" onClick={() => formOpen ? closeForm() : startCreate()} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700">{formOpen ? "Close Form" : `New ${config.singular}`}</button> : null}
        </div>
      </div>
      {success ? <p role="status" className="mb-4 rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{success}</p> : null}
      {error && !formOpen ? <p role="alert" className="mb-4 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p> : null}
      {formOpen ? <form onSubmit={requestSave} className="mb-6 rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-slate-600">{editing ? `Edit ${config.singular}` : `New ${config.singular}`}</h2>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {config.fields.map((field, index) => <label key={field.key} className="flex flex-col gap-1 text-xs font-semibold uppercase tracking-wide text-slate-500">{field.label}
            {field.type === "select" ? <select autoFocus={index === 0} required={field.required} disabled={busy} value={values[field.key] ?? ""} onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))} className={inputClass}>{field.options?.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
              : field.type === "textarea" ? <textarea autoFocus={index === 0} required={field.required} disabled={busy} value={values[field.key] ?? ""} onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))} className={inputClass} rows={3} />
                : field.currency || (field.currencyWhen && values[field.currencyWhen] === "FIXED")
                  ? <CurrencyInput autoFocus={index === 0} required={field.required && !(editing && field.disabledOnEdit)} disabled={busy || Boolean(editing && field.disabledOnEdit)} min={field.min} max={field.max} step={field.step} value={values[field.key] ?? ""} onChange={(value) => setValues((current) => ({ ...current, [field.key]: value }))} className={inputClass} />
                : <input autoFocus={index === 0} required={field.required && !(editing && field.disabledOnEdit)} disabled={busy || Boolean(editing && field.disabledOnEdit)} type={field.type === "number" ? "number" : "text"} min={field.min ?? (field.type === "number" ? 1 : undefined)} max={field.max} maxLength={field.maxLength} step={field.step ?? (field.type === "number" ? 1 : undefined)} value={values[field.key] ?? ""} onChange={(event) => setValues((current) => ({ ...current, [field.key]: field.lettersOnly ? event.target.value.replace(/[^A-Za-z ]/g, "") : field.key === "code" ? (field.maxLength ? event.target.value.slice(0, field.maxLength) : event.target.value).toUpperCase() : event.target.value }))} className={inputClass} />}
          </label>)}
        </div>
        {error ? <p role="alert" className="mt-3 text-sm text-red-600">{error}</p> : null}
        <div className="mt-4 flex gap-2"><button disabled={busy} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">{busy ? "Saving…" : "Save"}</button><button type="button" disabled={busy} onClick={closeForm} className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-600">Cancel</button></div>
      </form> : null}
      {!formOpen ? <>
      <label className="mb-4 block max-w-md"><span className="sr-only">Search {config.title.toLowerCase()}</span><input type="search" value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} placeholder={`Search ${config.title.toLowerCase()} by name or code...`} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100" /></label>
      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white"><table className="min-w-full text-left text-sm"><thead className="bg-slate-100 text-slate-500"><tr>{config.columns.map((column) => <th key={column.key} className="px-4 py-3">{column.label}</th>)}<th className="px-4 py-3 text-right">Actions</th></tr></thead><tbody>
        {loading ? <tr><td colSpan={config.columns.length + 1} className="px-4 py-8 text-center text-slate-500">Loading…</td></tr> : visibleRows.length ? displayedRows.map((row) => <tr key={String(row[config.idKey])} className="border-t border-slate-100">{config.columns.map((column) => <td key={column.key} className={`px-4 py-3 ${column.key === "code" ? "font-mono font-semibold" : ""}`}>{column.key === "value" && row.type === "PERCENTAGE" ? `${row.value}%` : column.key === "threshold_units" ? String(row.threshold_units ?? "—") : String(row[column.key] ?? "") || "—"}</td>)}<td className="px-4 py-3 text-right"><div className="flex justify-end gap-2">{!archiveView ? <><button type="button" disabled={busy} onClick={() => startEdit(row)} className="rounded-md border border-slate-200 px-3 py-1.5 text-xs text-slate-600">Edit</button><button type="button" disabled={busy} onClick={() => { setError(""); setArchiveTarget(row); }} className="rounded-md border border-rose-200 px-3 py-1.5 text-xs text-rose-700">Archive</button></> : <button type="button" disabled={busy} onClick={() => setRestoreTarget(row)} className="rounded-md border border-emerald-200 px-3 py-1.5 text-xs text-emerald-700">Restore</button>}</div></td></tr>) : <tr><td colSpan={config.columns.length + 1} className="px-4 py-8 text-center text-slate-500">{search ? "No matching records." : `No ${archiveView ? "archived" : "active"} records.`}</td></tr>}
      </tbody></table></div>
      {config.pageSize ? <Pagination page={currentPage} total={visibleRows.length} size={config.pageSize} onChange={setPage} label="racks" /> : null}
      </> : null}
      <ConfirmDialog open={saveConfirmOpen} title={editing ? `Confirm Update ${config.singular}` : `Confirm Create ${config.singular}`} message={<div><p>Confirm {editing ? "updating" : "creating"} this {config.singular.toLowerCase()}:</p><dl className="mt-2 space-y-1 rounded-lg bg-slate-50 p-3">{config.fields.filter((field) => values[field.key]?.trim()).map((field) => <div key={field.key} className="flex justify-between gap-4"><dt className="text-slate-500">{field.label}</dt><dd className="text-right font-medium text-slate-800">{values[field.key]}</dd></div>)}</dl>{error ? <p role="alert" className="mt-2 text-red-600">{error}</p> : null}</div>} confirmLabel={editing ? "Confirm Update" : "Confirm Create"} cancelLabel="Cancel" busy={busy} onConfirm={() => void save()} onCancel={() => setSaveConfirmOpen(false)} />
      <ConfirmDialog open={archiveTarget !== null} title={`Archive ${config.singular}?`} message={archiveTarget ? <>{`Are you sure you want to archive ${String(archiveTarget.name ?? archiveTarget.code ?? config.singular)}?`}{error ? <span role="alert" className="mt-2 block text-red-600">{error}</span> : null}</> : null} confirmLabel="Archive" cancelLabel="Cancel" tone="danger" busy={busy} onConfirm={() => { if (archiveTarget) void changeStatus(archiveTarget, false); }} onCancel={() => { if (!busy) { setArchiveTarget(null); setError(""); } }} />
      <ConfirmDialog open={restoreTarget !== null} title={`Confirm Restore ${config.singular}`} message={restoreTarget ? `Restore ${String(restoreTarget.name ?? restoreTarget.code ?? config.singular)} to the active list?` : null} confirmLabel="Restore" cancelLabel="Cancel" busy={busy} onConfirm={() => { if (restoreTarget) void changeStatus(restoreTarget, true); }} onCancel={() => { if (!busy) setRestoreTarget(null); }} />
    </div>
  </AdminOnly>;
}
