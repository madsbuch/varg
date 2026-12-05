/** Weekly goals (.spec/goals.json): the versions, the rules, the count, and Mímir's tools. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { freshData } from "../src/lib/store";
import {
  GOAL_TEXT_LENGTH,
  goalFor,
  goalProblems,
  MAX_TARGETS,
  progressLabel,
  strapZones,
  weekOf,
  weekProgress,
  withGoal,
  workoutsOf,
  type GoalDraft,
} from "../src/lib/goals";
import { chatItems, newChat, runTurn, systemPrompt, type TurnContext } from "../src/lib/mimir";
import { EX, seedExercises } from "../src/lib/seed";
import { parseJsonAs } from "../src/lib/schema";
import type { GarminActivity } from "../src/lib/garmin";
import type { HrZones } from "../src/lib/hr";
import type { AppData, GoalTarget, Session, WeeklyGoal } from "../src/types";
import { must } from "./must";

const MON = "2026-11-30";
const NOW = "2026-12-03T10:00:00.000Z"; // a Thursday

/** The owner's own example: 3 strength, 3 hard, 150 minutes of zone 2. */
const OWNER: GoalTarget[] = [
  { label: "Strength", measure: { kind: "strength", minSets: 6 }, goal: 3 },
  { label: "Hard", measure: { kind: "hard", zone: 4, minMinutes: 10 }, goal: 3 },
  { label: "Zone 2", measure: { kind: "zoneMinutes", from: 2, to: 2 }, goal: 150 },
];
const draft = (over: Partial<GoalDraft> = {}): GoalDraft => ({ text: "Volume first; no leg strength.", targets: OWNER, from: MON, ...over });

const goal = (id: string, from: string, writtenAt: string, targets: GoalTarget[] = OWNER): WeeklyGoal => ({ id, from, writtenAt, text: id, targets });

/** A finished session at noon on `day`, `minutes` long, with `sets` done sets of `exerciseId`. */
function session(id: string, day: string, minutes: number, sets = 0, exerciseId: string = EX.benchPress, extra: Partial<Session> = {}): Session {
  const start = new Date(`${day}T12:00:00`).getTime();
  return {
    id,
    name: id,
    date: new Date(start).toISOString(),
    finishedAt: new Date(start + minutes * 60000).toISOString(),
    entries: sets > 0 ? [{ id: `${id}-e`, exerciseId, sets: Array.from({ length: sets }, (_, i) => ({ id: `${id}-s${i}`, weight: 80, reps: 5, done: true })) }] : [],
    ...extra,
  };
}

/** A watch activity overlapping noon on `day`. Zones in minutes, 1-5. */
function activity(id: number, day: string, minutes: number, zoneMinutes: number[] | undefined, startOffsetMin = -2): GarminActivity {
  return {
    id,
    name: `watch-${id}`,
    type: "walking",
    start: new Date(`${day}T12:00:00`).getTime() + startOffsetMin * 60000,
    seconds: minutes * 60,
    ...(zoneMinutes ? { hrZones: zoneMinutes.map((m) => m * 60) } : {}),
  };
}

const ZONES: HrZones = { floors: [95, 114, 133, 152, 171], max: 190 };

describe("weeks and versions", () => {
  // Spec: GOL-1
  test("a week runs Monday to Sunday, in local days", () => {
    expect(weekOf("2026-11-30")).toBe(MON);
    expect(weekOf("2026-12-03")).toBe(MON);
    expect(weekOf("2026-12-06")).toBe(MON);
    expect(weekOf("2026-12-07")).toBe("2026-12-07");
    expect(weekOf("2027-01-01")).toBe("2026-12-28");
  });

  // Spec: GOL-1
  test("a week is held to the newest version written for it or before; a past week keeps its own; none ends the goal", () => {
    const d: AppData = {
      ...freshData(null),
      goals: [
        goal("g1", "2026-11-23", "2026-11-23T08:00:00Z"),
        goal("g2", MON, "2026-12-01T08:00:00Z"),
        goal("g3", "2026-12-14", "2026-12-02T08:00:00Z", []),
      ],
    };
    expect(goalFor(d, "2026-11-16")).toBeUndefined();
    expect(goalFor(d, "2026-11-23")?.id).toBe("g1");
    expect(goalFor(d, MON)?.id).toBe("g2");
    expect(goalFor(d, "2026-12-07")?.id).toBe("g2");
    expect(goalFor(d, "2026-12-14")).toBeUndefined();
  });

  test("the spec's values are the code's", () => {
    const Values = z.object({ values: z.array(z.object({ id: z.string(), value: z.unknown() })) });
    const spec = parseJsonAs(Values, readFileSync(join(import.meta.dir, "..", ".spec", "goals.json"), "utf8"));
    if (!spec.ok) throw new Error(spec.problems.join());
    const value = (id: string) => z.number().parse(must(spec.value.values.find((v) => v.id === id)).value);
    expect(MAX_TARGETS).toBe(value("goals.max-targets"));
    expect(GOAL_TEXT_LENGTH).toBe(value("goals.text-length"));
  });
});

describe("the rules", () => {
  // Spec: GOL-2, GOL-4
  test("the owner's goal passes", () => {
    expect(goalProblems(draft(), MON)).toEqual([]);
  });

  // Spec: GOL-4
  test("every problem comes back with its path", () => {
    const problems = goalProblems(
      draft({
        text: " ",
        from: "2026-12-02",
        targets: [
          { label: "Strength", measure: { kind: "strength", minSets: 0 }, goal: 3 },
          { label: "strength", measure: { kind: "hard", zone: 6, minMinutes: 10 }, goal: 2, cap: 1 },
          { label: "Zone 2", measure: { kind: "zoneMinutes", from: 3, to: 2 }, goal: 150.5 },
          { label: "", measure: { kind: "workouts", minMinutes: 20 }, goal: 30 },
        ],
      }),
      MON,
    );
    expect(problems).toEqual([
      "text: say in a few lines what the weeks are for",
      "from: 2026-12-02 is not a Monday",
      "targets[0].measure.minSets: 1-40 sets",
      'targets[1].label: "strength" is used twice',
      "targets[1].measure.zone: 1-5",
      "targets[1].cap: a whole number from goal (2) to 21",
      "targets[2].measure: from 3 is above to 2",
      "targets[2].goal: a whole number, 1-2400",
      "targets[3].label: 1-24 characters, a word or two",
      "targets[3].goal: a whole number, 1-21",
    ]);
  });

  // Spec: GOL-4
  test("a week that has passed keeps the goal it had", () => {
    expect(goalProblems(draft({ from: "2026-11-23" }), MON)).toEqual(["from: 2026-11-23 has passed; a goal applies from this week (2026-11-30) or a later Monday"]);
  });

  test("too many counters", () => {
    const many = Array.from({ length: MAX_TARGETS + 1 }, (_, i): GoalTarget => ({ label: `T${i}`, measure: { kind: "workouts", minMinutes: 20 }, goal: 1 }));
    expect(goalProblems(draft({ targets: many }), MON)).toEqual([`targets: ${MAX_TARGETS + 1}; at most ${MAX_TARGETS}`]);
  });

  // Spec: GOL-1
  test("a new version is kept; the same goal again is not", () => {
    const first = withGoal(freshData(null), draft({ reason: "asked" }), "g1", NOW, MON);
    if ("problems" in first) throw new Error(first.problems.join());
    expect(first.unchanged).toBe(false);
    expect(first.goal).toEqual({ id: "g1", from: MON, writtenAt: NOW, text: "Volume first; no leg strength.", targets: OWNER, reason: "asked" });
    const again = withGoal(first.data, draft(), "g2", NOW, MON);
    if ("problems" in again) throw new Error(again.problems.join());
    expect(again.unchanged).toBe(true);
    expect(again.data.goals.length).toBe(1);
  });
});

describe("the count", () => {
  // Spec: GOL-3
  test("the watch's zones win over the strap's; the strap fills in; a watch-only walk counts on its own", () => {
    const strap = { avg: 140, max: 160, every: 60, trace: [120, 120, 140, 160, 0, 175] };
    const sessions = [
      session("lift", "2026-12-01", 40, 0, EX.benchPress, { heartRate: strap }),
      session("circuit", "2026-12-02", 20, 0, EX.benchPress, { heartRate: strap }),
    ];
    const activities = [activity(1, "2026-12-01", 45, [5, 20, 10, 5, 0]), activity(2, "2026-12-04", 50, [10, 40, 0, 0, 0])];
    const w = workoutsOf({ sessions, exercises: seedExercises(), activities, zones: ZONES });
    expect(w.map((x) => [x.key, x.zoneSource, x.zones])).toEqual([
      ["lift", "watch", [300, 1200, 600, 300, 0]],
      ["circuit", "strap", [0, 120, 60, 60, 60]],
      ["garmin-2", "watch", [600, 2400, 0, 0, 0]],
    ]);
  });

  test("the strap's trace without zones is no heart rate, never a guess", () => {
    expect(strapZones({ avg: 140, max: 160, every: 5, trace: [140] }, null)).toBeUndefined();
    expect(strapZones({ avg: 0, max: 0, every: 5, trace: [0, 0] }, ZONES)).toBeUndefined();
  });

  // Spec: GOL-3
  test("strength counts done sets of weight × reps exercises only", () => {
    const s = session("mixed", "2026-12-01", 50, 4);
    const extra = { ...s, entries: [
      ...s.entries,
      { id: "pu", exerciseId: EX.pushUp, sets: [{ id: "p1", reps: 20, done: true }, { id: "p2", reps: 20, done: true }] },
      { id: "bp2", exerciseId: EX.benchPress, sets: [{ id: "u1", done: false, target: { weight: 80, reps: 5 } }, { id: "u2", weight: 80, reps: 5, done: true }] },
    ] };
    expect(must(workoutsOf({ sessions: [extra], exercises: seedExercises(), activities: [], zones: null })[0]).weightedSets).toBe(5);
  });

  // Spec: GOL-2, GOL-3
  test("the owner's week: a gym visit counts for three, an easy circuit is not hard, a workout without heart rate is named", () => {
    const data: AppData = { ...freshData(null), goals: [goal("g", MON, "2026-11-30T08:00:00Z")] };
    const sessions = [
      session("Push heavy", "2026-11-30", 75, 8),
      session("Pull heavy", "2026-12-02", 70, 7),
      session("Easy Varg 24", "2026-12-03", 25),
      session("Arms", "2026-12-03", 30, 5, EX.benchPress, { date: new Date("2026-12-03T18:00:00").toISOString(), finishedAt: new Date("2026-12-03T18:30:00").toISOString() }),
      session("Last week", "2026-11-29", 60, 9),
    ];
    const activities = [
      activity(1, "2026-11-30", 76, [5, 25, 10, 15, 0]), // push + circuit + flush: three counters
      activity(2, "2026-12-02", 71, [10, 30, 15, 8, 2]), // 10 min in 4+: hard, exactly
      activity(3, "2026-12-03", 26, [2, 10, 8, 4, 0]), // easy: 4 min in 4+
      activity(4, "2026-12-01", 60, [5, 50, 3, 0, 0]), // a walk Varg never saw
    ];
    const w = workoutsOf({ sessions, exercises: seedExercises(), activities, zones: null });
    const p = weekProgress(data, MON, w);
    const by = (label: string) => must(p.targets.find((t) => t.target.label === label));
    expect(progressLabel(by("Strength"))).toBe("2 / 3");
    expect(by("Strength").counted.map((x) => x.name)).toEqual(["Push heavy", "Pull heavy"]);
    expect(progressLabel(by("Hard"))).toBe("2 / 3");
    expect(by("Hard").counted.map((x) => x.name)).toEqual(["Push heavy", "Pull heavy"]);
    expect(progressLabel(by("Zone 2"))).toBe("115 / 150 min");
    expect(by("Zone 2").met).toBe(false);
    expect(p.noHeartRate.map((x) => x.name)).toEqual(["Arms"]);
  });

  test("a cap is met and then over", () => {
    const capped: GoalTarget[] = [{ label: "Hard", measure: { kind: "hard", zone: 4, minMinutes: 5 }, goal: 1, cap: 1 }];
    const data: AppData = { ...freshData(null), goals: [goal("g", MON, "2026-11-30T08:00:00Z", capped)] };
    const two = [session("a", "2026-11-30", 30), session("b", "2026-12-01", 30)];
    const acts = [activity(1, "2026-11-30", 31, [0, 0, 0, 6, 0]), activity(2, "2026-12-01", 31, [0, 0, 0, 0, 6])];
    const p = weekProgress(data, MON, workoutsOf({ sessions: two, exercises: [], activities: acts, zones: null }));
    expect([p.targets[0]?.value, p.targets[0]?.met, p.targets[0]?.over]).toEqual([2, true, true]);
  });
});

/* --------------------------- A fake OpenRouter ----------------------------- */

interface Reply { say?: string; calls?: { name: string; args: unknown }[] }
let script: Reply[] = [];
const results: string[] = [];
const prompts: string[] = [];
const realFetch = globalThis.fetch;
const Sent = z.object({ messages: z.array(z.object({ role: z.string(), content: z.string().nullable() })) });

beforeEach(() => {
  script = [];
  results.length = 0;
  prompts.length = 0;
  Object.defineProperty(globalThis, "window", { value: globalThis, configurable: true });
  const fake = (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const parsed = parseJsonAs(Sent, typeof init?.body === "string" ? init.body : "{}");
    if (parsed.ok) {
      results.push(...parsed.value.messages.filter((m) => m.role === "tool").map((m) => m.content ?? ""));
      prompts.push(parsed.value.messages.find((m) => m.role === "system")?.content ?? "");
    }
    const next = script.shift();
    if (next === undefined) return Promise.reject(new Error("no more scripted replies"));
    const calls = (next.calls ?? []).map((c, i) => ({ id: `c-${results.length}-${i}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }));
    const message = calls.length > 0 ? { role: "assistant", content: next.say ?? null, tool_calls: calls } : { role: "assistant", content: next.say ?? null };
    return Promise.resolve(new Response(JSON.stringify({ model: "test/m", choices: [{ message }] }), { status: 200 }));
  };
  globalThis.fetch = Object.assign(fake, { preconnect: realFetch.preconnect });
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

function harness(start: AppData = freshData(null)) {
  let data: AppData = newChat(start, "c1", NOW);
  const ctx: TurnContext = {
    settings: { apiKey: "sk-or-test", model: "test/m" },
    chatId: "c1",
    read: () => data,
    update: (fn) => { data = fn(data); },
    open: () => undefined,
    now: () => NOW,
  };
  return { ctx, data: () => data };
}

describe("Mímir sets the weekly goal", () => {
  // Spec: GOL-4, GOL-6
  test("a goal the owner agreed to is saved from this Monday, shown as a card, and counted back", async () => {
    const h = harness({ ...freshData(null), sessions: [session("Push heavy", "2026-12-01", 70, 8)] });
    script = [
      { calls: [{ name: "set_weekly_goal", args: { text: "Volume first.", targets: OWNER, reason: "Owner wants free days" } }] },
      { say: "Set." },
    ];
    await runTurn(h.ctx, "Ja, lav det som et ugemål");
    const saved = must(h.data().goals[0]);
    expect([saved.from, saved.targets, saved.reason]).toEqual([MON, OWNER, "Owner wants free days"]);
    const card = chatItems(h.data(), "c1").find((r) => r.body.kind === "goal");
    expect(card?.body.kind === "goal" ? card.body.goalId : "").toBe(saved.id);
    const answer = parseJsonAs(z.object({ ok: z.boolean(), thisWeek: z.object({ targets: z.array(z.object({ label: z.string(), done: z.string() })) }) }), must(results[results.length - 1]));
    if (!answer.ok) throw new Error(answer.problems.join());
    expect(answer.value.thisWeek.targets.map((t) => `${t.label} ${t.done}`)).toEqual(["Strength 1 / 3", "Hard 0 / 3", "Zone 2 0 / 150 min"]);
  });

  // Spec: GOL-2, GOL-4
  test("a measure the app cannot count comes back with its path, and nothing is saved", async () => {
    const h = harness();
    script = [
      { calls: [{ name: "set_weekly_goal", args: { text: "x", targets: [{ label: "Vibes", measure: { kind: "feelGood" }, goal: 3 }], reason: "r" } }] },
      { calls: [{ name: "set_weekly_goal", args: { text: "x", targets: OWNER, reason: "r", from: "2026-11-23" } }] },
      { say: "Fixing." },
    ];
    await runTurn(h.ctx, "Goal");
    expect(h.data().goals).toEqual([]);
    // Each request resends the chat: the tool answers so far, in order.
    expect(results.some((r) => r.includes("arguments.targets[0].measure.kind"))).toBe(true);
    expect(results.some((r) => r.includes("from: 2026-11-23 has passed"))).toBe(true);
  });

  // Spec: GOL-6
  test("every chat carries the goal in force and this week's count", () => {
    const data: AppData = { ...freshData(null), goals: [goal("g", MON, "2026-11-30T08:00:00Z")], sessions: [session("Pull heavy", "2026-12-02", 70, 7)] };
    const prompt = systemPrompt(data, "test/m", new Date(NOW));
    expect(prompt).toContain("The weekly goal followed now (version 1, from 2026-11-30)");
    expect(prompt).toContain("- Strength (workouts with 6+ weighted sets): 1 / 3");
    expect(prompt).toContain("- Zone 2 (minutes in zone 2): 0 / 150 min");
    expect(prompt).toContain("4 days left counting today");
    expect(prompt).toContain("Without heart rate, counted toward no heart-rate counter: 2026-12-02 Pull heavy.");
    expect(systemPrompt(freshData(null), "test/m", new Date(NOW))).toContain("There is no weekly goal now.");
  });

  // Spec: GOL-6
  test("get_weeks reads past weeks against the goals they had", async () => {
    const h = harness({
      ...freshData(null),
      goals: [goal("old", "2026-11-23", "2026-11-23T08:00:00Z", [must(OWNER[0])]), goal("g", MON, "2026-11-30T08:00:00Z")],
      sessions: [session("Last week lift", "2026-11-25", 60, 6)],
    });
    script = [{ calls: [{ name: "get_weeks", args: { weeks: 3 } }] }, { say: "Read." }];
    await runTurn(h.ctx, "How did my weeks go?");
    const weeks = parseJsonAs(z.array(z.object({ week: z.string(), goalVersion: z.number().optional(), goal: z.null().optional() })), must(results[0]));
    if (!weeks.ok) throw new Error(weeks.problems.join());
    expect(weeks.value.map((w) => [w.week, w.goalVersion ?? null])).toEqual([[MON, 2], ["2026-11-23", 1], ["2026-11-16", null]]);
    expect(must(results[0])).toContain('"counted":["2026-11-25 Last week lift"]');
  });
});
