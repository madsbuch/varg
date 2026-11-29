/**
 * The owner's form as of now: form.ts over the Garmin cache and the
 * training data. Mímir's get_form and the Saga's Form both call this, so
 * they never disagree.
 */
// Spec: FRM-4
import type { AppData } from "../types";
import { garminSnapshot, matchSessions, type GarminState } from "./garmin";
import type { ProgressInput } from "./progress";
import { addDays, dayOf } from "./calendar";
import { formOf, type Form } from "./form";

export function currentForm(data: AppData, g: GarminState = garminSnapshot(), now = Date.now()): Form {
  return formOf({
    today: dayOf(now),
    days: g.days,
    activities: g.activities,
    details: g.details,
    sessions: data.sessions,
    readiness: g.readiness,
    ftp: g.ftp,
    zones: g.zones,
    fitnessAge: g.fitnessAge,
    lastSync: g.lastSync,
    addDays,
    dayOf,
  });
}

/** What did not come through from Garmin, each with why: for Mímir and the Form screen, in red. */
export function formProblems(g: GarminState): string[] {
  // Refused for Garmin's limit is not failed: those are read again on the next sync.
  const failed = g.details.filter((d) => d.problem !== undefined && !d.problem.includes("HTTP 429"));
  return [
    ...(g.error !== undefined ? [g.error] : []),
    ...(g.dayErrors ?? []),
    ...(failed.length > 0 ? [`${failed.length} activit${failed.length === 1 ? "y" : "ies"} not read: ${failed[0]?.problem ?? ""}`] : []),
  ];
}

/** The record progress.ts reads: all of the Garmin history and every session. */
// Spec: FRM-9
export function progressInput(data: AppData, g: GarminState = garminSnapshot()): ProgressInput {
  const finished = data.sessions.filter((s) => s.finishedAt !== undefined);
  return {
    days: g.days,
    activities: g.activities,
    details: g.details,
    sessions: finished,
    exercises: data.exercises,
    matched: matchSessions(finished, g.activities),
    dayOf,
  };
}
