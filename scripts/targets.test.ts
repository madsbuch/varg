/**
 * A logged program's targets: the rules a program's targets keep, how a
 * session starts from them, and how a set reads against its target.
 */
import { describe, expect, test } from "bun:test";
import { EX, seedExercises } from "../src/lib/seed";
import { templateProblems } from "../src/lib/template-check";
import { entryWithTargets } from "../src/lib/store";
import { missedTarget, targetText } from "../src/lib/targets";
import { readProgram } from "../src/lib/mimir";
import type { WorkoutSet } from "../src/types";

const exercises = seedExercises();

function logged(targets: unknown): unknown {
  return {
    name: "Pull Day",
    description: "Back and biceps.",
    level: "intermediate",
    plan: {
      kind: "logged",
      exercises: [EX.backSquat, EX.pullUp, EX.plank],
      scheme: "3 × 5 @ 100 kg · 3 × 8 · 3 × 60 s",
      estimateMinutes: 45,
      targets,
    },
  };
}

function problems(raw: unknown): string[] {
  const r = readProgram(raw, "mimir-test");
  return r.template ? templateProblems(r.template, exercises) : r.problems;
}

describe("a logged program's targets", () => {
  const good = [
    { exerciseId: EX.backSquat, sets: [{ weight: 100, reps: 5 }, { weight: 100, reps: 5 }, { weight: 100, reps: 5 }] },
    { exerciseId: EX.pullUp, sets: [{ reps: 8 }, { reps: 8 }] },
    { exerciseId: EX.plank, sets: [{ seconds: 60 }] },
  ];

  test("a program with targets in what each exercise counts passes", () => {
    expect(problems(logged(good))).toEqual([]);
    // Targets are optional: a program without them is as it was.
    expect(problems(logged(undefined))).toEqual([]);
  });

  test("a target the set cannot log, a range or an unknown exercise is refused", () => {
    expect(problems(logged([{ exerciseId: EX.plank, sets: [{ reps: 10 }] }])).join()).toContain("a time exercise takes seconds only");
    expect(problems(logged([{ exerciseId: EX.pullUp, sets: [{ reps: 8, weight: 10 }] }])).join()).toContain("a reps exercise takes reps only");
    expect(problems(logged([{ exerciseId: EX.backSquat, sets: [{ weight: 100 }] }])).join()).toContain("takes reps (and kg)");
    expect(problems(logged([{ exerciseId: EX.deadlift, sets: [{ weight: 100, reps: 5 }] }])).join()).toContain("not one of the plan's exercises");
    expect(problems(logged([good[1], good[1]])).join()).toContain("a second set list");
    expect(problems(logged([{ exerciseId: EX.pullUp, sets: [] }])).join()).toContain("needs 1-20 sets");
    // A range is not a whole count: the schema refuses it before the rules.
    expect(problems(logged([{ exerciseId: EX.pullUp, sets: [{ reps: "8-12" }] }])).join()).toContain("reps");
  });
});

describe("a session from targets", () => {
  test("one set per prescribed set, each with its target and nothing done", () => {
    const e = entryWithTargets(EX.backSquat, [{ weight: 100, reps: 5 }, { weight: 102.5, reps: 3 }]);
    expect(e.sets.map((s) => [s.target, s.done, s.reps])).toEqual([
      [{ weight: 100, reps: 5 }, false, undefined],
      [{ weight: 102.5, reps: 3 }, false, undefined],
    ]);
    expect(entryWithTargets(EX.pullUp, undefined).sets.length).toBe(1);
  });

  test("a set misses its target when anything prescribed falls short or is left out", () => {
    const set = (s: Partial<WorkoutSet>): WorkoutSet => ({ id: "w", done: true, target: { weight: 27.5, reps: 12 }, ...s });
    expect(missedTarget(set({ weight: 27.5, reps: 12 }))).toBe(false);
    expect(missedTarget(set({ weight: 30, reps: 12 }))).toBe(false);
    expect(missedTarget(set({ weight: 27.5, reps: 8 }))).toBe(true);
    expect(missedTarget(set({ reps: 12 }))).toBe(true); // the kg was never typed
    expect(missedTarget(set({ done: false }))).toBe(false); // not done yet is not missed
    expect(missedTarget({ id: "w", done: true, reps: 3 })).toBe(false); // no target
  });

  test("targets read as labels in the exercise's units", () => {
    expect(targetText("weight_reps", { weight: 27.5, reps: 12 })).toBe("27.5 kg × 12");
    expect(targetText("weight_reps", { reps: 8 })).toBe("× 8");
    expect(targetText("reps", { reps: 20 })).toBe("20 reps");
    expect(targetText("time", { seconds: 90 })).toBe("1:30");
    expect(targetText("distance_time", { meters: 2000 })).toBe("2 km");
  });
});
