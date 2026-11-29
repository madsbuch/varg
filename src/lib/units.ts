import { formatDateWith } from "./dates";
// Varg is metric-only: weights in kg, distances in meters (shown as km).

export function roundW(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Epley estimated one-rep max from a working set. */
export function estimate1RM(weightKg: number, reps: number): number {
  if (reps <= 0) return 0;
  if (reps === 1) return weightKg;
  return weightKg * (1 + reps / 30);
}

export function kmFromMeters(m: number): number {
  return roundW(m / 1000);
}

export function metersFromKm(km: number): number {
  return km * 1000;
}

export function formatSeconds(total: number): string {
  const t = Math.max(0, Math.round(total));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const pad = (x: number) => x.toString().padStart(2, "0");
  if (h > 0) return `${h}:${pad(m)}:${pad(s)}`;
  return `${m}:${pad(s)}`;
}

/**
 * Parse a number the way a European keypad produces one.
 *
 * Danish (and most continental) Android keypads emit "," on the decimal
 * key, and `Number("102,5")` is NaN. Every numeric input in the app must
 * go through this — writing undefined on a comma silently erased the
 * weight the athlete had just typed while the field still showed it.
 *
 * Returns undefined for empty or genuinely unparseable input, so callers
 * can distinguish "cleared" from "typed something wrong".
 */
export function parseDecimal(input: string): number | undefined {
  const s = input.trim().replace(",", ".");
  // A plain decimal, nothing else: Number() would also take "0x1f", "1e3"
  // and " " and turn them into numbers no keypad meant.
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(s)) return undefined;
  const n = Number.parseFloat(s);
  return Number.isFinite(n) ? n : undefined;
}

/** A whole number of things (reps): digits only, so "5.5" is a mistake, not 5. */
export function parseWhole(input: string): number | undefined {
  const s = input.trim();
  return /^\d{1,6}$/.test(s) ? Number.parseInt(s, 10) : undefined;
}

/** Parse "mm:ss" or "h:mm:ss" or plain seconds into seconds. */
export function parseTime(input: string): number | undefined {
  const s = input.trim();
  if (!s) return undefined;
  if (!s.includes(":")) return parseDecimal(s);
  let total = 0;
  for (const part of s.split(":")) {
    const p = parseDecimal(part);
    if (p === undefined) return undefined;
    total = total * 60 + p;
  }
  return total;
}

export function formatDate(iso: string): string {
  const d = new Date(iso);
  return formatDateWith(d, undefined, { year: "numeric", month: "short", day: "numeric" });
}

export function formatRelative(iso: string): string {
  const then = new Date(iso).getTime();
  const now = Date.now();
  const diff = Math.round((now - then) / 1000);
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  const days = Math.floor(diff / 86400);
  if (days < 30) return `${days}d ago`;
  return formatDate(iso);
}
