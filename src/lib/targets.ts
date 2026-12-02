/**
 * A logged set's target against what was done. The target is what the
 * program prescribed (SetTarget, written by Mímir into the logged plan); the
 * set's own fields are what was actually lifted. One place for the label and
 * for "missed", so the session screen, the session sheet and Mímir's history
 * say the same thing.
 */
import type { Metric, SetTarget, WorkoutSet } from "../types";
import { formatSeconds, kmFromMeters, roundW } from "./units";

/** The target as a label: "27.5 kg × 12", "× 8", "1:30", "2 km". */
export function targetText(metric: Metric, t: SetTarget): string {
  switch (metric) {
    case "weight_reps":
      return t.weight !== undefined ? `${roundW(t.weight)} kg × ${t.reps ?? "?"}` : `× ${t.reps ?? "?"}`;
    case "reps":
      return `${t.reps ?? "?"} reps`;
    case "time":
      return t.seconds !== undefined ? formatSeconds(t.seconds) : "?";
    case "distance_time":
      return t.meters !== undefined ? `${kmFromMeters(t.meters)} km` : "?";
  }
}

/** The set holds something that was done (a number typed in). */
export function setHasData(s: WorkoutSet): boolean {
  return s.weight != null || s.reps != null || s.seconds != null || s.meters != null;
}

/**
 * Done, but short of the target: any prescribed amount the set did not
 * reach, a prescribed field left empty included (so a forgotten kg shows).
 * A set with nothing done has not missed yet; it has not been done.
 */
export function missedTarget(s: WorkoutSet): boolean {
  const t = s.target;
  if (!t || !setHasData(s)) return false;
  const short = (want: number | undefined, got: number | undefined) => want !== undefined && (got === undefined || got < want);
  return short(t.weight, s.weight) || short(t.reps, s.reps) || short(t.seconds, s.seconds) || short(t.meters, s.meters);
}
