import { config } from "../config.js";

export const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function formatTime(minutes: number): string {
  const hh = String(Math.floor(minutes / 60)).padStart(2, "0");
  const mm = String(minutes % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function formatRange(start: number, end: number): string {
  return `${formatTime(start)}–${formatTime(end)}`;
}

export function formatDuration(minutes: number): string {
  const hours = minutes / 60;
  return `${hours} ${hours === 1 ? "hour" : "hours"}`;
}

export function describeShift(shift: { day: number; startMin: number; endMin: number; label?: string }): string {
  const label = shift.label ? ` ${shift.label}` : "";
  return `${DAY_NAMES[shift.day]} ${formatRange(shift.startMin, shift.endMin)}${label}`;
}

let dateFormat: Intl.DateTimeFormat | null = null;
let clockFormat: Intl.DateTimeFormat | null = null;

export function today(now: Date = new Date()): string {
  dateFormat ??= new Intl.DateTimeFormat("en-CA", { timeZone: config.timeZone });
  return dateFormat.format(now);
}

export function minutesNow(now: Date = new Date()): number {
  clockFormat ??= new Intl.DateTimeFormat("en-GB", { timeZone: config.timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const parts = clockFormat.format(now).split(":");
  return Number(parts[0]) * 60 + Number(parts[1]);
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function dayOfWeek(date: string): number {
  return (new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7;
}

export function weekStartOf(date: string): string {
  return addDays(date, -dayOfWeek(date));
}

export function isMonday(date: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && dayOfWeek(date) === 0;
}

export function hasStarted(shift: { date: string; startMin: number }, now: Date = new Date()): boolean {
  const t = today(now);
  return shift.date < t || (shift.date === t && shift.startMin <= minutesNow(now));
}
