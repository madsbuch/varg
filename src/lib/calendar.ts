/**
 * The workout calendar (.spec/calendar.json): a workout planned for a day.
 * Mímir plans days (its schedule tool, or a one-off program saved for a
 * day); the owner moves, removes and adds entries on the Den. All of it is
 * pure functions of the data, so the Den and Mímir change it the same way.
 *
 * Days are local calendar days, YYYY-MM-DD: "Tuesday" is the owner's
 * Tuesday, wherever the phone's clock says it is.
 */
import { formatDateWith } from "./dates";
import type { AppData, CalendarEntry, SavedProgram, Template } from "../types";
import { localDate } from "./garmin";

/** Days after today the Den shows. Spec: calendar.days-ahead */
export const DAYS_AHEAD = 6;

/** The local day of a moment. */
export function dayOf(ms: number): string {
  return localDate(ms);
}

/** The day `n` days after `day` (n may be negative). */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map((x) => Number.parseInt(x, 10));
  const date = new Date(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + n, 12);
  return localDate(date.getTime());
}

/** "Mon 30 Nov": a day as a label. */
export function dayLabel(day: string, today?: string): string {
  if (today !== undefined) {
    if (day === today) return "Today";
    if (day === addDays(today, 1)) return "Tomorrow";
  }
  const [y, m, d] = day.split("-").map((x) => Number.parseInt(x, 10));
  return formatDateWith(new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1, 12), "en-GB", { weekday: "short", day: "numeric", month: "short" });
}

/** The entries of one day, in the order they were planned. */
export function entriesOn(data: AppData, day: string): CalendarEntry[] {
  return data.calendar.filter((e) => e.date === day).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/** Done: a finished session of the entry's program on its day. */
// Spec: CAL-6
export function isDone(data: AppData, entry: CalendarEntry): boolean {
  return data.sessions.some((s) => s.finishedAt !== undefined && s.templateId === entry.templateId && dayOf(new Date(s.date).getTime()) === entry.date);
}

/** The programs the Hunt lists: all but the one-offs, which live on their day. */
// Spec: CAL-4
export function libraryPrograms(programs: readonly SavedProgram[]): SavedProgram[] {
  return programs.filter((p) => p.oneOff !== true);
}

export function withEntry(data: AppData, entry: CalendarEntry): AppData {
  return { ...data, calendar: [...data.calendar.filter((e) => e.id !== entry.id), entry] };
}

/** Move an entry to another day. */
// Spec: CAL-3
export function movedEntry(data: AppData, id: string, date: string): AppData {
  return { ...data, calendar: data.calendar.map((e) => (e.id === id ? { ...e, date } : e)) };
}

/**
 * Take an entry off the calendar. A one-off program it was the only day of,
 * and that no session was logged with, goes with it: it was made for that
 * day and nothing else.
 */
// Spec: CAL-3, CAL-4
export function withoutEntry(data: AppData, id: string): AppData {
  const entry = data.calendar.find((e) => e.id === id);
  if (!entry) return data;
  const calendar = data.calendar.filter((e) => e.id !== id);
  const program = data.programs.find((p) => p.id === entry.templateId);
  const orphan =
    program?.oneOff === true &&
    !calendar.some((e) => e.templateId === program.id) &&
    !data.sessions.some((s) => s.templateId === program.id);
  return { ...data, calendar, programs: orphan ? data.programs.filter((p) => p.id !== program.id) : data.programs };
}

/** The program an entry names, or undefined when it is gone. */
export function entryTemplate(programs: readonly SavedProgram[], entry: CalendarEntry): Template | undefined {
  return programs.find((p) => p.id === entry.templateId)?.template;
}
