"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import Sidebar from "@/components/Sidebar";
import Topbar from "@/components/Topbar";
import LogoutConfirm from "@/components/LogoutConfirm";

const CHROME_LESS_PATHS = ["/login", "/two-factor-authentication"];

export default function AppShell({
  children,
}: {
  children: ReactNode;
}) {
  const pathname = usePathname();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [sidebarPreferenceLoaded, setSidebarPreferenceLoaded] = useState(false);

  const isChromeLess = CHROME_LESS_PATHS.some(
    (path) => pathname === path || pathname.startsWith(`${path}/`),
  );

  // Close the mobile drawer whenever we navigate to a new page.
  useEffect(() => {
    setMobileNavOpen(false);
  }, [pathname]);

  useEffect(() => {
    setSidebarCollapsed(window.localStorage.getItem("ohmygas-sidebar-collapsed") === "true");
    setSidebarPreferenceLoaded(true);
  }, []);

  useEffect(() => {
    if (sidebarPreferenceLoaded) {
      window.localStorage.setItem("ohmygas-sidebar-collapsed", String(sidebarCollapsed));
    }
  }, [sidebarCollapsed, sidebarPreferenceLoaded]);

  return (
    <>
      <LogoutConfirm />
      {isChromeLess ? (
        children
      ) : (
        <div className="flex min-h-screen">
          <Sidebar
            mobileOpen={mobileNavOpen}
            onClose={() => setMobileNavOpen(false)}
            collapsed={sidebarCollapsed}
          />
          <div className="flex min-w-0 flex-1 flex-col">
            <Topbar
              onMenuClick={() => setMobileNavOpen(true)}
              onSidebarToggle={() => setSidebarCollapsed((collapsed) => !collapsed)}
              sidebarCollapsed={sidebarCollapsed}
            />
            <main className="flex-1">{children}</main>
          </div>
        </div>
      )}
    </>
  );
}
