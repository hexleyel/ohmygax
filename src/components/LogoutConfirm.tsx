"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import ConfirmDialog from "@/components/ConfirmDialog";
import { useSession } from "@/context/SessionContext";
import { getCashSessionStatus } from "@/utils/api-services/cashSessionService";

/** Single logout confirmation shared by the topbar and sidebar buttons. */
export default function LogoutConfirm() {
  const { logoutPending, logout, cancelLogout } = useSession();
  const router = useRouter();
  const [checkingShift, setCheckingShift] = useState(false);
  const [shiftAlertOpen, setShiftAlertOpen] = useState(false);
  const [checkError, setCheckError] = useState("");

  async function confirmLogout() {
    setCheckingShift(true);
    setCheckError("");
    try {
      const { openSession } = await getCashSessionStatus();
      if (openSession) {
        cancelLogout();
        setShiftAlertOpen(true);
        return;
      }
      await logout();
    } catch (error) {
      setCheckError(error instanceof Error ? error.message : "Could not verify the active cash shift.");
    } finally {
      setCheckingShift(false);
    }
  }

  return (
    <>
    <ConfirmDialog
      open={logoutPending}
      title="Are you sure you want to log out?"
      message={checkError ? <span className="text-red-600">{checkError}</span> : null}
      confirmLabel="Log Out"
      cancelLabel="Cancel"
      tone="danger"
      busy={checkingShift}
      onConfirm={confirmLogout}
      onCancel={() => { setCheckError(""); cancelLogout(); }}
    />
    <ConfirmDialog
      open={shiftAlertOpen}
      title="Active Shift Detected"
      message="You currently have an open shift. Please close your shift in Cash Management before logging out."
      confirmLabel="Go to Cash Management"
      cancelLabel="Cancel"
      tone="primary"
      onConfirm={() => {
        setShiftAlertOpen(false);
        router.push("/transactions/cash-management");
      }}
      onCancel={() => setShiftAlertOpen(false)}
    />
    </>
  );
}
