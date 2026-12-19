export type Role = "admin" | "manager" | "worker";

export interface User {
  _id: string;
  name: string;
  email: string;
  role: Role;
  certifications: string[];
  maxWeeklyMinutes: number;
  locationIds: string[];
}

export interface Location {
  _id: string;
  name: string;
}

export interface Shift {
  _id: string;
  scheduleId: string;
  locationId: string;
  label: string;
  date: string;
  day: number;
  startMin: number;
  endMin: number;
  requiredCert: string | null;
  tags: string[];
  seat: number;
  assignedUserId: string | null;
  assignedName?: string | null;
  description?: string;
  unfilledReason?: string | null;
  version: number;
}

export interface TeamMember {
  id: string;
  name: string;
  certifications: string[];
  minutes: number;
  maxWeeklyMinutes: number;
}

export interface WeekView {
  schedule: null | {
    _id: string;
    weekStart: string;
    status: "draft" | "published";
    solverStats: null | { status: string; runtimeMs: number; filled: number; unfilled: number; hoursSpreadMinutes: number; preferredMatches: number };
    publishedAt: string | null;
  };
  shifts: Shift[];
  team: TeamMember[];
  coverage: { filled: number; total: number };
  hoursSpreadMinutes: number;
}

export interface Dashboard extends WeekView {
  pendingSwaps: number;
  openSwaps: number;
  coverageByDay: { day: number; total: number; filled: number }[];
  recentActivity: AuditEntry[];
}

export interface AuditEntry {
  _id: string;
  at: string;
  actorName: string;
  action: string;
  summary: string;
}

export interface SwapStep {
  shiftId: string;
  fromUserId: string | null;
  toUserId: string;
  fromName?: string | null;
  toName?: string;
  shiftDescription?: string;
}

export interface Swap {
  _id: string;
  status: "open" | "accepted" | "pending_approval" | "approved" | "denied" | "cancelled" | "expired";
  kind: "direct" | "chain";
  requesterId: string;
  requesterName: string;
  takerName: string | null;
  rawMessage: string | null;
  steps: SwapStep[];
  shift: (Shift & { description: string }) | null;
  history: { at: string; by: string; from: string | null; to: string; note?: string }[];
  eligibleForMe: null | { ok: boolean; reason: string | null };
  createdAt: string;
}

export interface Notification {
  _id: string;
  title: string;
  body: string;
  read: boolean;
  createdAt: string;
}
