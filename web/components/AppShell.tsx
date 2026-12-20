"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { api } from "@/lib/api";
import { useLive } from "@/lib/live";
import { useSession } from "@/lib/session";
import { timeAgo } from "@/lib/time";
import type { Notification, Role } from "@/lib/types";
import { Spinner, toast } from "./ui";

const NAV: Record<Role, { href: string; label: string; icon: string }[]> = {
  manager: [
    { href: "/manager", label: "Schedule", icon: "▦" },
    { href: "/manager/swaps", label: "Swaps", icon: "⇄" },
    { href: "/manager/copilot", label: "Copilot", icon: "✦" },
    { href: "/manager/rules", label: "Rules", icon: "≡" },
    { href: "/manager/forecast", label: "Forecast", icon: "↗" },
    { href: "/manager/templates", label: "Shift templates", icon: "◫" },
    { href: "/manager/activity", label: "Activity & AI", icon: "◷" },
    { href: "/policy", label: "Handbook Q&A", icon: "?" },
  ],
  admin: [],
  worker: [
    { href: "/worker", label: "My week", icon: "▦" },
    { href: "/worker/swaps", label: "Swaps", icon: "⇄" },
    { href: "/worker/availability", label: "Availability", icon: "◷" },
    { href: "/policy", label: "Handbook Q&A", icon: "?" },
  ],
};

export function AppShell({ children, role }: { children: ReactNode; role?: Role | Role[] }) {
  const { user, locations, unread, loading, refresh, logout } = useSession();
  const router = useRouter();
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState<Notification[]>([]);

  useEffect(() => {
    if (!loading && !user) router.replace("/login");
  }, [loading, user, router]);

  useLive(["notification"], (_e, payload) => {
    const note = payload as Notification;
    toast(`${note.title}: ${note.body}`, "info");
    refresh();
  });

  if (loading || !user) return <Spinner />;
  const allowed = role ? (Array.isArray(role) ? role : [role]) : null;
  const navRole: Role = user.role === "admin" ? "manager" : user.role;
  if (allowed && !allowed.includes(user.role) && !(user.role === "admin" && allowed.includes("manager"))) {
    router.replace(navRole === "manager" ? "/manager" : "/worker");
    return <Spinner />;
  }

  async function toggleNotes() {
    setOpen(!open);
    if (open) return;
    const notifications = await api.get<Notification[]>("/notifications");
    setNotes(notifications);
    await api.post("/notifications/read");
    refresh();
  }

  return (
    <div className="min-h-screen bg-ink-50">
      <aside className="fixed inset-y-0 left-0 hidden w-60 flex-col border-r border-ink-100 bg-white md:flex">
        <div className="flex items-center gap-2 px-5 py-5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-600 text-sm font-bold text-white">SP</div>
          <div>
            <p className="text-sm font-semibold text-ink-900">ShiftPilot</p>
            <p className="text-xs text-ink-500">{locations[0]?.name ?? ""}</p>
          </div>
        </div>
        <nav className="flex-1 space-y-0.5 px-3">
          {NAV[navRole].map((item) => {
            const active = item.href === path || (item.href !== "/manager" && item.href !== "/worker" && path.startsWith(item.href));
            return (
              <Link key={item.href} href={item.href}
                className={`flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium ${active ? "bg-brand-50 text-brand-700" : "text-ink-700 hover:bg-ink-50"}`}>
                <span className="w-4 text-center text-base leading-none">{item.icon}</span>
                {item.label}
              </Link>
            );
          })}
        </nav>
        <div className="border-t border-ink-100 px-5 py-4">
          <p className="text-sm font-medium text-ink-900">{user.name}</p>
          <p className="text-xs capitalize text-ink-500">{user.role}</p>
          <button onClick={logout} className="mt-2 text-xs font-medium text-brand-600 hover:underline">Sign out</button>
        </div>
      </aside>

      <div className="md:pl-60">
        <header className="sticky top-0 z-30 flex items-center justify-between border-b border-ink-100 bg-white/90 px-6 py-3 backdrop-blur">
          <div className="flex gap-1 overflow-x-auto md:hidden">
            {NAV[navRole].map((item) => (
              <Link key={item.href} href={item.href} className="whitespace-nowrap rounded-md px-2 py-1 text-xs text-ink-700 hover:bg-ink-100">{item.label}</Link>
            ))}
          </div>
          <p className="hidden text-sm text-ink-500 md:block">Live updates on</p>
          <button onClick={logout} className="ml-2 whitespace-nowrap text-xs font-medium text-brand-600 md:hidden">Sign out</button>
          <div className="relative ml-auto md:ml-0">
            <button onClick={toggleNotes} className="relative rounded-lg p-2 text-ink-700 hover:bg-ink-100" aria-label="Notifications">
              <span className="text-lg leading-none">🔔</span>
              {unread > 0 && (
                <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-semibold text-white">{unread}</span>
              )}
            </button>
            {open && (
              <div className="absolute right-0 mt-2 w-80 rounded-xl border border-ink-100 bg-white p-2 shadow-lg">
                <p className="px-2 py-1 text-xs font-semibold uppercase tracking-wide text-ink-500">Notifications</p>
                {notes.length === 0 && <p className="px-2 py-4 text-sm text-ink-500">Nothing yet.</p>}
                <div className="max-h-96 overflow-y-auto">
                  {notes.map((n) => (
                    <div key={n._id} className="rounded-lg px-2 py-2 hover:bg-ink-50">
                      <p className="text-sm font-medium text-ink-900">{n.title}</p>
                      <p className="text-sm text-ink-700">{n.body}</p>
                      <p className="mt-0.5 text-xs text-ink-500">{timeAgo(n.createdAt)}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </header>
        <main className="mx-auto max-w-7xl px-6 py-8">{children}</main>
      </div>
    </div>
  );
}
