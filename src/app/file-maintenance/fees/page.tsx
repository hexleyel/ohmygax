"use client";

import { useCallback, useEffect, useState } from "react";
import CurrencyInput from "@/components/CurrencyInput";
import AdminOnly from "@/components/AdminOnly";
import ConfirmDialog from "@/components/ConfirmDialog";
import { getSettings, updateSettings } from "@/utils/api-services/settingsService";
import { isNonNegativeDecimal } from "@/lib/formValidation";

type Fee = { fee_id: number; name: string; amount: number | string; unit_type: "flat" | "per_lpg_unit"; status: "active" | "archived"; archived_at: string | null };

function FeeMaintenanceView() {
  const [cylinderFee, setCylinderFee] = useState("150");
  const [deliveryFee, setDeliveryFee] = useState("15");
  const [cylinderArchived, setCylinderArchived] = useState(false);
  const [deliveryArchived, setDeliveryArchived] = useState(false);
  const [editingDefault, setEditingDefault] = useState<"cylinder" | "delivery" | null>(null);
  const [defaultFeeDraft, setDefaultFeeDraft] = useState("");
  const [fees, setFees] = useState<Fee[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [showNewFee, setShowNewFee] = useState(false);
  const [feeName, setFeeName] = useState("");
  const [feeAmount, setFeeAmount] = useState("");
  const [feeUnitType, setFeeUnitType] = useState<"flat" | "per_lpg_unit">("flat");
  const [feeActive, setFeeActive] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [pendingFee, setPendingFee] = useState<Fee | null>(null);
  const [pendingDefaultStatus, setPendingDefaultStatus] = useState<{ kind: "cylinder" | "delivery"; archive: boolean } | null>(null);
  const [createConfirmOpen, setCreateConfirmOpen] = useState(false);
  const [defaultSaveConfirmOpen, setDefaultSaveConfirmOpen] = useState(false);
  const [customSaveFeeId, setCustomSaveFeeId] = useState<number | null>(null);
  const [editingFeeId, setEditingFeeId] = useState<number | null>(null);
  const [customFeeDraft, setCustomFeeDraft] = useState({ name: "", amount: "", unit_type: "flat" as "flat" | "per_lpg_unit" });

  const loadFees = useCallback(async () => {
    const response = await fetch(`/api/fees${showArchived ? "?archived=1" : ""}`, { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load fees.");
    setFees(Array.isArray(data) ? data : []);
  }, [showArchived]);

  useEffect(() => {
    getSettings().then((settings) => {
      setCylinderFee(settings.cylinder_exchange_fee ?? "150");
      setDeliveryFee(settings.delivery_fee_per_unit ?? "15");
      setCylinderArchived(settings.cylinder_exchange_fee_archived === "true");
      setDeliveryArchived(settings.delivery_fee_per_unit_archived === "true");
    });
  }, []);

  useEffect(() => { loadFees().catch((err) => setError(err instanceof Error ? err.message : "Could not load fees.")); }, [loadFees]);

  function editDefaultFee(kind: "cylinder" | "delivery") {
    setEditingDefault(kind);
    setDefaultFeeDraft(kind === "cylinder" ? cylinderFee : deliveryFee);
    setError("");
  }

  function requestSaveDefaultFee() {
    if (!editingDefault) return;
    setError(""); setMessage("");
    if (!isNonNegativeDecimal(defaultFeeDraft) || Number(defaultFeeDraft) > 9_999_999_999.99) { setError("Enter a valid non-negative fee amount."); return; }
    setDefaultSaveConfirmOpen(true);
  }

  async function saveDefaultFee() {
    if (!editingDefault) return;
    setBusy(true);
    try {
      if (editingDefault === "cylinder") {
        await updateSettings({ cylinder_exchange_fee: defaultFeeDraft });
        setCylinderFee(defaultFeeDraft);
      } else {
        await updateSettings({ delivery_fee_per_unit: defaultFeeDraft });
        setDeliveryFee(defaultFeeDraft);
      }
      setMessage(`${editingDefault === "cylinder" ? "Cylinder Exchange Fee" : "Delivery Fee"} saved. POS and Delivery will use the updated value.`);
      setEditingDefault(null);
      setDefaultSaveConfirmOpen(false);
    } catch (err) { setError(err instanceof Error ? err.message : "Failed to save fee settings."); }
    finally { setBusy(false); }
  }

  async function toggleDefaultArchive() {
    if (!pendingDefaultStatus) return;
    const { kind, archive } = pendingDefaultStatus;
    const key = kind === "cylinder" ? "cylinder_exchange_fee_archived" : "delivery_fee_per_unit_archived";
    setBusy(true); setError(""); setMessage("");
    try {
      await updateSettings({ [key]: archive ? "true" : "false" });
      if (kind === "cylinder") setCylinderArchived(archive);
      else setDeliveryArchived(archive);
      setMessage(`${kind === "cylinder" ? "Cylinder Exchange Fee" : "Delivery Fee"} ${archive ? "archived" : "restored"}. POS and Delivery will ${archive ? "skip" : "use"} this fee for new transactions.`);
      setPendingDefaultStatus(null);
    } catch (err) { setError(err instanceof Error ? err.message : "Failed to update fee status."); }
    finally { setBusy(false); }
  }

  function requestCreateFee(event: React.FormEvent) {
    event.preventDefault(); setError(""); setMessage("");
    const amount = Number(feeAmount);
    if (!feeName.trim() || !isNonNegativeDecimal(feeAmount) || amount > 9_999_999_999.99) { setError("Enter a fee name and valid non-negative amount."); return; }
    setCreateConfirmOpen(true);
  }

  async function createFee() {
    const amount = Number(feeAmount);
    setBusy(true);
    try {
      const response = await fetch("/api/fees", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: feeName.trim(), amount, unit_type: feeUnitType, status: feeActive ? "active" : "archived" }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not create fee.");
      setShowNewFee(false); setFeeName(""); setFeeAmount(""); setFeeUnitType("flat"); setFeeActive(true);
      setCreateConfirmOpen(false);
      setMessage(`Fee “${data.name}” created.`); await loadFees();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not create fee."); }
    finally { setBusy(false); }
  }

  async function updateFeeStatus() {
    if (!pendingFee) return;
    setBusy(true); setError(""); setMessage("");
    const nextStatus = pendingFee.status === "active" ? "archived" : "active";
    try {
      const response = await fetch(`/api/fees/${pendingFee.fee_id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: nextStatus }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not update fee.");
      setMessage(`Fee “${data.name}” ${nextStatus === "archived" ? "archived" : "restored"}.`); setPendingFee(null); await loadFees();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not update fee."); }
    finally { setBusy(false); }
  }

  function beginEditFee(fee: Fee) {
    setEditingFeeId(fee.fee_id);
    setCustomFeeDraft({ name: fee.name, amount: String(fee.amount), unit_type: fee.unit_type });
    setError("");
  }

  function requestSaveCustomFee(feeId: number) {
    setError(""); setMessage("");
    if (!customFeeDraft.name.trim() || !isNonNegativeDecimal(customFeeDraft.amount) || Number(customFeeDraft.amount) > 9_999_999_999.99) { setError("Enter a fee name and valid non-negative amount."); return; }
    setCustomSaveFeeId(feeId);
  }

  async function saveCustomFee(feeId: number) {
    setBusy(true);
    try {
      const response = await fetch(`/api/fees/${feeId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...customFeeDraft, amount: Number(customFeeDraft.amount) }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not update fee.");
      setEditingFeeId(null); setCustomSaveFeeId(null); setMessage(`Fee “${data.name}” updated.`); await loadFees();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not update fee."); }
    finally { setBusy(false); }
  }

  return <div className="min-h-screen bg-slate-50 p-6 text-slate-900">
    <header className="mb-6 flex flex-wrap items-end justify-between gap-3"><div><p className="text-sm uppercase tracking-[0.3em] text-blue-600">File Maintenance</p><h1 className="text-3xl font-semibold uppercase">Fee Maintenance</h1><p className="mt-1 text-sm text-slate-500">Manage default POS/Delivery fees and additional fee records.</p></div><button type="button" onClick={() => { setError(""); setShowNewFee(true); }} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700">+ New Fee</button></header>
    {error ? <p role="alert" className="mb-4 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p> : null}{message ? <p role="status" className="mb-4 rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{message}</p> : null}
    <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white"><div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-4"><div><h2 className="font-semibold text-slate-800">All Fees</h2><p className="text-xs text-slate-500">Default POS and Delivery fees are managed here alongside additional fees.</p></div><button type="button" onClick={() => setShowArchived((value) => !value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700">{showArchived ? "View Active Fees" : "View Archived Fees"}</button></div><div className="overflow-x-auto"><table className="min-w-full text-left text-sm"><thead className="bg-slate-100 text-slate-500"><tr><th className="px-4 py-3">Fee</th><th className="px-4 py-3">Amount</th><th className="px-4 py-3">Unit</th><th className="px-4 py-3">Status</th><th className="px-4 py-3 text-right">Action</th></tr></thead><tbody>
      {(["cylinder", "delivery"] as const).map((kind) => { const editing = editingDefault === kind; const name = kind === "cylinder" ? "Cylinder Exchange Fee" : "Delivery Fee"; const value = kind === "cylinder" ? cylinderFee : deliveryFee; const archived = kind === "cylinder" ? cylinderArchived : deliveryArchived; if (archived !== showArchived) return null; return <tr key={kind} className="border-t border-slate-200"><td className="px-4 py-3 font-medium">{name}</td><td className="px-4 py-3 tabular-nums">{editing ? <CurrencyInput decimalOnly autoFocus aria-label={`${name} amount`} value={defaultFeeDraft} onChange={setDefaultFeeDraft} className="w-32 rounded-lg border border-slate-300 px-3 py-1.5 text-right" /> : `\u20B1${Number(value).toFixed(2)}`}</td><td className="px-4 py-3">{kind === "cylinder" ? "Per exchange / flat" : "Per LPG unit"}</td><td className="px-4 py-3 capitalize">{archived ? "Archived" : "Active"}</td><td className="px-4 py-3 text-right"><div className="flex justify-end gap-2">{editing ? <><button type="button" disabled={busy} onClick={requestSaveDefaultFee} className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">Save</button><button type="button" disabled={busy} onClick={() => setEditingDefault(null)} className="rounded-md border border-slate-300 px-3 py-1.5 text-xs">Cancel</button></> : <><button type="button" onClick={() => editDefaultFee(kind)} className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-blue-500 hover:text-blue-700">Edit</button><button type="button" disabled={busy} onClick={() => setPendingDefaultStatus({ kind, archive: !archived })} className={`rounded-md border px-3 py-1.5 text-xs font-semibold disabled:opacity-50 ${archived ? "border-blue-200 text-blue-700 hover:bg-blue-50" : "border-red-200 text-red-700 hover:bg-red-50"}`}>{archived ? "Restore" : "Archive"}</button></>}</div></td></tr>; })}
      {fees.map((fee) => { const editing = editingFeeId === fee.fee_id; return <tr key={fee.fee_id} className="border-t border-slate-200"><td className="px-4 py-3 font-medium">{editing ? <input aria-label={`Fee name ${fee.name}`} maxLength={120} value={customFeeDraft.name} onChange={(event) => setCustomFeeDraft((current) => ({ ...current, name: event.target.value }))} className="w-full min-w-36 rounded-lg border border-slate-300 px-2 py-1.5" /> : fee.name}</td><td className="px-4 py-3 tabular-nums">{editing ? <CurrencyInput decimalOnly aria-label={`Fee amount ${fee.name}`} value={customFeeDraft.amount} onChange={(amount) => setCustomFeeDraft((current) => ({ ...current, amount }))} className="w-32 rounded-lg border border-slate-300 px-2 py-1.5 text-right" /> : `\u20B1${Number(fee.amount).toFixed(2)}`}</td><td className="px-4 py-3">{editing ? <select value={customFeeDraft.unit_type} onChange={(event) => setCustomFeeDraft((current) => ({ ...current, unit_type: event.target.value as "flat" | "per_lpg_unit" }))} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5"><option value="flat">Flat</option><option value="per_lpg_unit">Per LPG unit</option></select> : fee.unit_type === "flat" ? "Flat" : "Per LPG unit"}</td><td className="px-4 py-3 capitalize">{fee.status}</td><td className="px-4 py-3 text-right"><div className="flex justify-end gap-2">{editing ? <><button type="button" disabled={busy} onClick={() => requestSaveCustomFee(fee.fee_id)} className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">Save</button><button type="button" disabled={busy} onClick={() => setEditingFeeId(null)} className="rounded-md border border-slate-300 px-3 py-1.5 text-xs">Cancel</button></> : <><button type="button" onClick={() => beginEditFee(fee)} className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:border-blue-500 hover:text-blue-700">Edit</button><button type="button" disabled={busy} onClick={() => setPendingFee(fee)} className={`rounded-md border px-3 py-1.5 text-xs font-semibold disabled:opacity-50 ${fee.status === "active" ? "border-red-200 text-red-700 hover:bg-red-50" : "border-blue-200 text-blue-700 hover:bg-blue-50"}`}>{fee.status === "active" ? "Archive" : "Restore"}</button></>}</div></td></tr>; })}
      {fees.length === 0 && (showArchived ? cylinderArchived && deliveryArchived : !cylinderArchived && !deliveryArchived) ? <tr><td colSpan={5} className="px-4 py-8 text-center text-slate-500">{showArchived ? "No archived fees." : "No additional fees yet."}</td></tr> : null}
      </tbody></table></div></section>
    {showNewFee ? <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"><form role="dialog" aria-modal="true" aria-labelledby="new-fee-title" onSubmit={requestCreateFee} className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-xl"><h2 id="new-fee-title" className="text-xl font-semibold">New Fee</h2><div className="mt-4 space-y-4"><label className="block text-sm font-medium text-slate-700">Fee name<input autoFocus required maxLength={120} value={feeName} onChange={(e) => setFeeName(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" placeholder="e.g. Handling Fee" /></label><label className="block text-sm font-medium text-slate-700">Amount ({"\u20B1"})<CurrencyInput decimalOnly required value={feeAmount} onChange={setFeeAmount} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2" /></label><label className="block text-sm font-medium text-slate-700">Unit<select value={feeUnitType} onChange={(e) => setFeeUnitType(e.target.value as "flat" | "per_lpg_unit")} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2"><option value="flat">Flat fee</option><option value="per_lpg_unit">Per LPG unit</option></select></label><label className="flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" checked={feeActive} onChange={(e) => setFeeActive(e.target.checked)} />Active</label></div>{error ? <p role="alert" className="mt-3 text-sm text-red-700">{error}</p> : null}<div className="mt-6 flex justify-end gap-2"><button type="button" disabled={busy} onClick={() => setShowNewFee(false)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm">Cancel</button><button type="submit" disabled={busy} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Create Fee</button></div></form></div> : null}
    <ConfirmDialog open={createConfirmOpen} title="Confirm Create Fee" message={<p>Create <strong>{feeName.trim()}</strong> for {"\u20B1"}{Number(feeAmount || 0).toFixed(2)} ({feeUnitType === "flat" ? "flat" : "per LPG unit"}) as {feeActive ? "active" : "archived"}?</p>} confirmLabel="Create Fee" cancelLabel="Cancel" busy={busy} onConfirm={() => void createFee()} onCancel={() => setCreateConfirmOpen(false)} />
    <ConfirmDialog open={defaultSaveConfirmOpen} title="Confirm Update Fee" message={<p>Update {editingDefault === "cylinder" ? "Cylinder Exchange Fee" : "Delivery Fee"} from {"\u20B1"}{Number(editingDefault === "cylinder" ? cylinderFee : deliveryFee).toFixed(2)} to {"\u20B1"}{Number(defaultFeeDraft || 0).toFixed(2)}?</p>} confirmLabel="Save Fee" cancelLabel="Cancel" busy={busy} onConfirm={() => void saveDefaultFee()} onCancel={() => setDefaultSaveConfirmOpen(false)} />
    <ConfirmDialog open={Boolean(pendingDefaultStatus)} title={`Confirm ${pendingDefaultStatus?.archive ? "Archive" : "Restore"} Fee`} message={pendingDefaultStatus ? <p>{pendingDefaultStatus.archive ? "Archive" : "Restore"} <strong>{pendingDefaultStatus.kind === "cylinder" ? "Cylinder Exchange Fee" : "Delivery Fee"}</strong>? {pendingDefaultStatus.archive ? "POS and Delivery will skip it for new transactions." : "POS and Delivery will apply it to new transactions again."}</p> : null} confirmLabel={pendingDefaultStatus?.archive ? "Archive Fee" : "Restore Fee"} cancelLabel="Cancel" tone={pendingDefaultStatus?.archive ? "danger" : "primary"} busy={busy} onConfirm={() => void toggleDefaultArchive()} onCancel={() => setPendingDefaultStatus(null)} />
    <ConfirmDialog open={customSaveFeeId !== null} title="Confirm Update Fee" message={customSaveFeeId !== null ? <div><p>Save these fee details?</p><dl className="mt-2 space-y-1 rounded-lg bg-slate-50 p-3"><div className="flex justify-between gap-4"><dt>Name</dt><dd className="font-medium">{customFeeDraft.name}</dd></div><div className="flex justify-between gap-4"><dt>Amount</dt><dd className="font-medium">{"\u20B1"}{Number(customFeeDraft.amount || 0).toFixed(2)}</dd></div><div className="flex justify-between gap-4"><dt>Unit</dt><dd className="font-medium">{customFeeDraft.unit_type === "flat" ? "Flat" : "Per LPG unit"}</dd></div></dl></div> : null} confirmLabel="Save Fee" cancelLabel="Cancel" busy={busy} onConfirm={() => { if (customSaveFeeId !== null) void saveCustomFee(customSaveFeeId); }} onCancel={() => setCustomSaveFeeId(null)} />
    <ConfirmDialog open={Boolean(pendingFee)} title={pendingFee?.status === "active" ? "Archive fee?" : "Restore fee?"} message={pendingFee ? `${pendingFee.status === "active" ? "Archive" : "Restore"} ${pendingFee.name}? ${pendingFee.status === "active" ? "It will no longer be available for new transactions." : "It will be active again."}` : undefined} confirmLabel={pendingFee?.status === "active" ? "Archive" : "Restore"} tone={pendingFee?.status === "active" ? "danger" : "primary"} busy={busy} onConfirm={updateFeeStatus} onCancel={() => setPendingFee(null)} />
  </div>;
}

export default function FeeMaintenancePage() { return <AdminOnly><FeeMaintenanceView /></AdminOnly>; }
