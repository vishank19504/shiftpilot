// The data model. Times are minutes since midnight; days are 0 = Monday ... 6 = Sunday;
// dates are "YYYY-MM-DD" strings; weekStart is always a Monday.

export type Role = "admin" | "manager" | "worker";

export interface TimeSlot {
  day: number;
  startMin: number;
  endMin: number;
}

export interface User {
  _id: string;
  name: string;
  email: string;
  passwordHash: string;
  role: Role;
  certifications: string[];
  maxWeeklyMinutes: number;
  locationIds: string[];
  createdAt: string;
}

export type PublicUser = Omit<User, "passwordHash">;

export interface Location {
  _id: string;
  name: string;
}

export interface Availability {
  _id: string; // `${userId}:${weekStart}`
  userId: string;
  weekStart: string;
  slots: TimeSlot[];
  preferred: TimeSlot[];
  updatedAt: string;
}

export interface ShiftTemplate {
  _id: string;
  locationId: string;
  label: string;
  days: number[];
  startMin: number;
  endMin: number;
  staffNeeded: number;
  staffByDay?: Record<string, number>; // per-day overrides, e.g. from the forecast
  requiredCert: string | null;
  tags: string[];
}

export interface SolverStats {
  status: string;
  runtimeMs: number;
  filled: number;
  unfilled: number;
  hoursSpreadMinutes: number;
  preferredMatches: number;
}

export interface Schedule {
  _id: string;
  locationId: string;
  weekStart: string;
  status: "draft" | "published";
  solverStats: SolverStats | null;
  unfilledReasons: Record<string, string>;
  createdAt: string;
  publishedAt: string | null;
}

export interface Shift {
  _id: string;
  scheduleId: string;
  locationId: string;
  templateId: string | null;
  label: string;
  date: string;
  day: number;
  startMin: number;
  endMin: number;
  requiredCert: string | null;
  tags: string[];
  seat: number;
  assignedUserId: string | null;
  version: number;
}

export type SwapStatus = "open" | "accepted" | "pending_approval" | "approved" | "denied" | "cancelled" | "expired";

export interface SwapStep {
  shiftId: string;
  fromUserId: string | null;
  toUserId: string;
}

export interface SwapHistoryEntry {
  at: string;
  by: string;
  from: SwapStatus | null;
  to: SwapStatus;
  note?: string;
}

export interface SwapRequest {
  _id: string;
  locationId: string;
  shiftId: string;
  requesterId: string;
  takerId: string | null;
  kind: "direct" | "chain";
  steps: SwapStep[];
  status: SwapStatus;
  rawMessage: string | null;
  note: string | null;
  history: SwapHistoryEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface AuditLog {
  _id: string;
  at: string;
  actorId: string;
  actorName: string;
  locationIds: string[];
  action: string;
  entity: string;
  entityId: string;
  summary: string;
  before: unknown;
  after: unknown;
}

export interface Notification {
  _id: string;
  userId: string;
  title: string;
  body: string;
  read: boolean;
  createdAt: string;
}

export type RuleSpec = Record<string, unknown> & { type: string };

export interface ConstraintRule {
  _id: string;
  locationId: string;
  text: string;
  spec: RuleSpec;
  readback: string;
  status: "confirmed";
  createdBy: string;
  createdAt: string;
}

export interface CopilotChange {
  shiftId: string;
  shiftLabel: string;
  fromUserId: string | null;
  fromName: string | null;
  toUserId: string;
  toName: string;
}

export interface AgentRun {
  _id: string;
  userId: string;
  locationId: string;
  weekStart: string;
  message: string;
  reply: string;
  changes: CopilotChange[];
  steps: { tool: string; args: Record<string, unknown>; result: string }[];
  mode: string;
  status: "proposed" | "approved" | "rejected" | "partially_applied";
  applied: string[];
  createdAt: string;
}
