"use client";

import { useEffect, useState } from "react";

export function useShiftXReportStatus() {
  const [status, setStatus] = useState({ loaded: false, failed: false, xReportGenerated: false });

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const response = await fetch("/api/cash-sessions", { cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error("Could not load current shift status.");
        if (active) setStatus({ loaded: true, failed: false, xReportGenerated: Boolean(data.xReportGenerated) });
      } catch {
        if (active) setStatus({ loaded: true, failed: true, xReportGenerated: false });
      }
    };

    void load();
    const interval = window.setInterval(load, 5000);
    window.addEventListener("focus", load);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener("focus", load);
    };
  }, []);

  return status;
}
