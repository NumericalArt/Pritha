import { z } from "zod";
import type { HistoryReport } from "./report-history";

export const agentIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/);
const optionalDate = z.union([z.literal(""), z.iso.date()]);
const dayLabels = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const week = [1, 2, 3, 4, 5, 6, 0].map(day => ({ day, label: dayLabels[day] }));

function validTimeZone(value: string) {
  try {
    if (!value || /^[+-]/.test(value)) return false;
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch { return false; }
}

export const calendarSchema = z.strictObject({
  days: z.array(z.number().int().min(0).max(6)).min(1).max(7).refine(days => new Set(days).size === days.length),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  timeZone: z.string().max(100).refine(validTimeZone, "Choose a valid time zone."),
  startDate: optionalDate,
  endDate: optionalDate,
}).refine(value => !value.startDate || !value.endDate || value.startDate <= value.endDate, "End date must be on or after the start date.");

export const draftSchema = z.strictObject({
  kind: z.literal("readiness_report"),
  title: z.string().trim().min(1).max(100),
  agentIds: z.array(agentIdSchema).min(1).max(64).refine(ids => new Set(ids).size === ids.length),
  calendar: calendarSchema,
});

export type Calendar = z.infer<typeof calendarSchema>;
export type TaskDraft = z.infer<typeof draftSchema>;
export type AgentRef = { id: string; name: string };
export type ScheduleControl = { available: boolean; enabled: boolean; version: number };
export type TaskSchedule = { state: "draft" | "active" | "paused" | "complete"; version: number; nextDue: string | null; trial: boolean };
export type ScheduledTask = { id: string; revision: number; draft: TaskDraft; targets: AgentRef[]; schedule?: TaskSchedule };
export type AgentObservation = AgentRef & {
  outcome: "passed" | "warnings" | "failed" | "unavailable";
  reason: string;
  checks: { label: string; status: "pass" | "warn" | "fail" }[];
};
export type TaskReport = { id: string; taskId: string; revision: number; title: string; calendar: Calendar; observedAt: string; results: AgentObservation[];
  trigger?: "manual" | "scheduled"; scheduledFor?: string; disposition?: "missed" | "failed"; note?: string };
export type TaskLibrary = { tasks: ScheduledTask[]; runs: HistoryReport[]; nextBefore: number | null; scheduler: ScheduleControl };

const DAY = 86_400_000;

export function describeCalendar(calendar: Calendar) {
  const days = week.filter(item => calendar.days.includes(item.day)).map(item => item.label).join(", ");
  return [days, calendar.time + " " + calendar.timeZone, calendar.startDate && "From " + calendar.startDate,
    calendar.endDate && "Through " + calendar.endDate].filter(Boolean).join(" · ");
}

/** Project an instant onto an ISO calendar in the selected zone, to minute precision. */
function wallTime(format: Intl.DateTimeFormat, instant: number) {
  const parts = Object.fromEntries(format.formatToParts(instant).map(part => [part.type, part.value]));
  return `${parts.year.padStart(4, "0")}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** A missing local minute is skipped. A repeated minute belongs to its first occurrence. */
function occurrence(format: Intl.DateTimeFormat, local: string) {
  const nominal = Date.parse(local + ":00Z");
  const candidates: number[] = [];
  for (const sample of [nominal - DAY, nominal + DAY]) {
    const offset = Date.parse(wallTime(format, sample) + ":00Z") - sample;
    const instant = nominal - offset;
    if (wallTime(format, instant) === local) candidates.push(instant);
  }
  return Math.min(...candidates);
}

export function upcomingDates(calendar: Calendar, now: number): string[] {
  if (!calendarSchema.safeParse(calendar).success) return [];
  const format = new Intl.DateTimeFormat("en-GB", {
    timeZone: calendar.timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  const today = wallTime(format, now).slice(0, 10);
  const first = calendar.startDate > today ? calendar.startDate : today;
  const start = Date.parse(first + "T00:00:00Z");
  const dates: string[] = [];
  // Four full weeks cover three weekly starts and a skipped clock change.
  for (let offset = 0; offset <= 28 && dates.length < 3; offset++) {
    const day = new Date(start + offset * DAY);
    if (day.getUTCFullYear() > 9999) break;
    const localDate = day.toISOString().slice(0, 10);
    if (calendar.endDate && localDate > calendar.endDate) break;
    if (!calendar.days.includes(day.getUTCDay())) continue;
    const instant = occurrence(format, localDate + "T" + calendar.time);
    if (Number.isFinite(instant) && instant > now) dates.push(new Date(instant).toISOString());
  }
  return dates;
}
