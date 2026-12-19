"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button, errorText } from "@/components/ui";
import { api } from "@/lib/api";
import { resetLive } from "@/lib/live";
import { useSession } from "@/lib/session";
import type { User } from "@/lib/types";

const DEMO = [
  { email: "manager@shiftpilot.dev", who: "Morgan Reyes", role: "Manager" },
  { email: "vishank@shiftpilot.dev", who: "Vishank", role: "Student worker" },
  { email: "maya@shiftpilot.dev", who: "Maya Patel", role: "Student worker" },
];
const showDemoLogin = process.env.NEXT_PUBLIC_DEMO_LOGIN !== "false";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { refresh } = useSession();
  const router = useRouter();

  async function signIn(e?: FormEvent, as?: string) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { user } = await api.post<{ user: User }>("/auth/login", { email: as ?? email, password: as ? "shiftpilot" : password });
      resetLive();
      await refresh();
      router.push(user.role === "worker" ? "/worker" : "/manager");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <div className="hidden flex-col justify-between bg-brand-700 p-12 text-white lg:flex">
        <div className="flex items-center gap-2">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-white text-sm font-bold text-brand-700">SP</div>
          <span className="text-lg font-semibold">ShiftPilot</span>
        </div>
        <div>
          <h1 className="text-4xl font-semibold leading-tight">The week&apos;s schedule,<br />built in seconds.</h1>
          <p className="mt-4 max-w-md text-brand-100">
            A solver builds a fair, rule-safe schedule. Workers swap shifts in plain English. Managers approve with one click,
            and every change is checked against the same rules.
          </p>
          <ul className="mt-8 space-y-3 text-sm text-brand-100">
            <li>✓ Auto-scheduling with OR-Tools (certifications, availability, rest, fairness)</li>
            <li>✓ Swaps and multi-person trade chains, with race-safe accepts</li>
            <li>✓ AI copilot, plain-English rules, demand forecast and handbook Q&amp;A</li>
          </ul>
        </div>
        <p className="text-xs text-brand-200">Demo data only. Hillside Dining is used as a sample team.</p>
      </div>

      <div className="flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-sm">
          <h2 className="text-2xl font-semibold text-ink-900">Sign in</h2>
          {showDemoLogin && (
            <p className="mt-1 text-sm text-ink-500">Use a demo account, or type one in. Every demo password is <code className="rounded bg-ink-100 px-1">shiftpilot</code>.</p>
          )}

          <form onSubmit={signIn} className="mt-8 space-y-4">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="email">Email</label>
              <input id="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="password">Password</label>
              <input id="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            </div>
            {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
            <Button type="submit" busy={busy} className="w-full">Sign in</Button>
          </form>

          {showDemoLogin && (
            <div className="mt-8">
              <p className="text-xs font-semibold uppercase tracking-wide text-ink-500">Demo accounts</p>
              <div className="mt-3 space-y-2">
                {DEMO.map((d) => (
                  <button key={d.email} onClick={() => signIn(undefined, d.email)} disabled={busy}
                    className="flex w-full items-center justify-between rounded-lg border border-ink-100 bg-white px-4 py-3 text-left shadow-card hover:border-brand-200 hover:bg-brand-50">
                    <span>
                      <span className="block text-sm font-medium text-ink-900">{d.who}</span>
                      <span className="block text-xs text-ink-500">{d.email}</span>
                    </span>
                    <span className="text-xs font-medium text-brand-600">{d.role} →</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
