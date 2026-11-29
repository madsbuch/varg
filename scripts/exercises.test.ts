/**
 * Mímir's new abilities (.spec/mimir.json): it edits any program, the ones
 * that used to ship built in included, and creates exercises with an
 * animation it authors, held to the built-ins' animation rules.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { z } from "zod";
import { EX, seedExercises } from "../src/lib/seed";
import { freshData } from "../src/lib/store";
import { checkedExercise, chatItems, EXAMPLE_MOTION, newChat, runTurn, type TurnContext } from "../src/lib/mimir";
import { motionProblems } from "../src/lib/motion-check";
import { checkMotion } from "../src/lib/motion-checker";
import { libraryFor } from "../src/lib/library";
import { setLoadedExercises, setLoadedPrograms, usableExercises } from "../src/lib/programs";
import { allVoiceLines } from "../src/lib/voice-clips";
import { templateProblems } from "../src/lib/template-check";
import { parseJsonAs } from "../src/lib/schema";
import type { AppData, MotionData } from "../src/types";
import { must } from "./must";

/** A SkiErg pull: arms high to the handles, hinge and pull them to the thighs, back up. */
const SKIERG: MotionData = {
  dur: 1.6,
  knees: [-1, -1],
  elbows: [1, 1],
  keys: [
    { at: 0, hip: [44, 55], lean: 0, feet: [[40, 88], [50, 88]], hands: [[54, 18], [57, 18]] },
    { at: 0.45, hip: [40, 62], lean: 35, feet: [[40, 88], [50, 88]], hands: [[52, 64], [55, 64]] },
    { at: 0.6, hip: [40, 62], lean: 35, feet: [[40, 88], [50, 88]], hands: [[52, 64], [55, 64]] },
    { at: 1, hip: [44, 55], lean: 0, feet: [[40, 88], [50, 88]], hands: [[54, 18], [57, 18]] },
  ],
  props: [{ kind: "cable", anchor: [68, 10] }, { kind: "line", from: [68, 6], to: [68, 88] }],
};
const skiErg = {
  name: "SkiErg",
  category: "cardio",
  metric: "time",
  muscles: ["lats", "core", "triceps"],
  cues: ["Arms high, then drive the handles down past the hips.", "Hinge as you pull; knees soft."],
  gear: [],
  motion: SKIERG,
};

/** The whole figure moved by (dx, dy): every limb keeps its reach. */
function shift(k: MotionData["keys"][number], dx: number, dy: number): MotionData["keys"][number] {
  const m = (p: readonly [number, number]): [number, number] => [p[0] + dx, p[1] + dy];
  return { ...k, hip: m(k.hip), feet: [m(k.feet[0]), m(k.feet[1])], hands: [m(k.hands[0]), m(k.hands[1])] };
}

// Spec: MIM-8
describe("the animation rules", () => {
  test("the prompt's example and a SkiErg pass", () => {
    expect(motionProblems(EXAMPLE_MOTION)).toEqual([]);
    expect(motionProblems(SKIERG)).toEqual([]);
  });

  test("a hand out of reach is refused, with where", () => {
    const far: MotionData = { ...SKIERG, keys: SKIERG.keys.map((k, i) => (i === 1 ? { ...k, hands: [[90, 64], [95, 64]] } : k)) };
    expect(motionProblems(far).join()).toContain("motion.keys[1].hands[0]");
  });

  test("a loop with a seam is refused", () => {
    const seam: MotionData = { ...SKIERG, keys: SKIERG.keys.map((k, i) => (i === 3 ? { ...k, hip: [45, 55] } : k)) };
    expect(motionProblems(seam).join()).toContain("seam");
  });

  test("a figure under the ground is refused", () => {
    const sunk: MotionData = { ...SKIERG, keys: SKIERG.keys.map((k) => shift(k, 0, 5)) };
    expect(motionProblems(sunk).join()).toContain("below the ground");
  });

  test("keys out of order are refused", () => {
    const order: MotionData = { ...SKIERG, keys: SKIERG.keys.map((k, i) => (i === 2 ? { ...k, at: 0.3 } : k)) };
    expect(motionProblems(order).join()).toContain("is not after");
  });

  test("a jump between two keys a moment apart is a snap", () => {
    const k0 = must(SKIERG.keys[0]);
    const moved = shift(k0, 14, 0);
    const snap: MotionData = {
      ...SKIERG,
      keys: [k0, { ...k0, at: 0.5 }, { ...moved, at: 0.5005 }, { ...moved, at: 0.9 }, { ...k0, at: 1 }],
    };
    expect(motionProblems(snap).join()).toContain("snaps");
  });
});

// Spec: MIM-8
describe("the animation check runs off the UI thread", () => {
  test("the worker answers what motionProblems answers", async () => {
    expect(await checkMotion(SKIERG)).toEqual([]);
    const seam: MotionData = { ...SKIERG, keys: SKIERG.keys.map((k, i) => (i === 3 ? { ...k, hip: [45, 55] } : k)) };
    expect(await checkMotion(seam)).toEqual(motionProblems(seam));
  });

  test("while a long animation is checked, the main thread keeps its turns", async () => {
    const long: MotionData = { ...SKIERG, dur: 12 };
    let gap = 0;
    let last = performance.now();
    const tick = setInterval(() => {
      const now = performance.now();
      gap = Math.max(gap, now - last);
      last = now;
    }, 5);
    const started = performance.now();
    await checkMotion(long);
    const took = performance.now() - started;
    clearInterval(tick);
    // The check itself takes a good while; no timer turn waited anywhere near it.
    expect(took).toBeGreaterThan(50);
    expect(gap).toBeLessThan(took / 2);
  });
});

/* --------------------------- A fake OpenRouter ----------------------------- */

interface Reply { say?: string; calls?: { name: string; args: unknown }[] }
let script: Reply[] = [];
const sent: string[] = [];
const realFetch = globalThis.fetch;
const Sent = z.object({ messages: z.array(z.object({ role: z.string(), content: z.string().nullable() })) });

beforeEach(() => {
  script = [];
  sent.length = 0;
  Object.defineProperty(globalThis, "window", { value: globalThis, configurable: true });
  const fake = (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const body = typeof init?.body === "string" ? init.body : "{}";
    const parsed = parseJsonAs(Sent, body);
    if (parsed.ok) sent.push(parsed.value.messages.map((m) => m.content ?? "").join("\n"));
    const next = script.shift();
    if (next === undefined) return Promise.reject(new Error("no more scripted replies"));
    const calls = (next.calls ?? []).map((c, i) => ({ id: `c-${sent.length}-${i}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }));
    const message = calls.length > 0 ? { role: "assistant", content: next.say ?? null, tool_calls: calls } : { role: "assistant", content: next.say ?? null };
    return Promise.resolve(new Response(JSON.stringify({ model: "test/m", choices: [{ message }] }), { status: 200 }));
  };
  globalThis.fetch = Object.assign(fake, { preconnect: realFetch.preconnect });
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

function harness() {
  let data: AppData = newChat(freshData(null), "c1", "2026-11-29T08:00:00.000Z");
  const ctx: TurnContext = {
    settings: { apiKey: "sk-or-test", model: "test/m" },
    chatId: "c1",
    read: () => data,
    // As in the app, the change lands a render later: the turn sees its own changes at once regardless.
    update: (fn) => { queueMicrotask(() => { data = fn(data); }); },
    open: () => undefined,
    now: () => "2026-11-29T08:00:00.000Z",
  };
  return { ctx, data: () => data };
}

describe("exercises Mímir creates", () => {
  // Spec: MIM-7
  test("are saved with their animation, shown as a card, and usable in a program in the same answer", async () => {
    const h = harness();
    script = [
      { calls: [{ name: "create_exercise", args: { exercise: skiErg } }] },
      { say: "SkiErg is in." },
    ];
    await runTurn(h.ctx, "Add a SkiErg");
    await Promise.resolve();
    const created = must(h.data().exercises.find((e) => e.name === "SkiErg"));
    expect(created.builtIn).toBe(false);
    expect(created.id.startsWith("ex-mimir-skierg-")).toBe(true);
    expect(libraryFor(created).anim).toEqual(SKIERG);
    expect(usableExercises(h.data().exercises).some((e) => e.id === created.id)).toBe(true);
    expect(chatItems(h.data(), "c1").some((r) => r.body.kind === "exercise" && r.body.exerciseId === created.id)).toBe(true);
  });

  test("never replace an app's own exercise or change a metric, and never take a name twice", async () => {
    const data = freshData(null);
    const builtIn = await checkedExercise(data, skiErg, EX.pushUp);
    expect("problems" in builtIn ? builtIn.problems.join() : "").toContain("not one you created");
    const twice = await checkedExercise(data, { ...skiErg, name: "Push-up" });
    expect("problems" in twice ? twice.problems.join() : "").toContain("is taken");
    const made = await checkedExercise(data, skiErg);
    if ("problems" in made) throw new Error(made.problems.join());
    const withIt = { ...data, exercises: [...data.exercises, made.exercise] };
    const metric = await checkedExercise(withIt, { ...skiErg, metric: "reps" }, made.exercise.id);
    expect("problems" in metric ? metric.problems.join() : "").toContain("logged as time");
  });

  test("a broken animation saves nothing, and the model is told why", async () => {
    const h = harness();
    const broken = { ...skiErg, motion: { ...SKIERG, keys: SKIERG.keys.map((k, i) => (i === 3 ? { ...k, hip: [45, 55] } : k)) } };
    script = [{ calls: [{ name: "create_exercise", args: { exercise: broken } }] }, { say: "Fixing." }];
    await runTurn(h.ctx, "Add a SkiErg");
    await Promise.resolve();
    expect(h.data().exercises.some((e) => e.name === "SkiErg")).toBe(false);
    expect(sent.at(-1)).toContain("seam");
  });
});

describe("editing programs", () => {
  // Spec: MIM-6, MIM-5
  test("Varg 18, which used to ship built in, gets a SkiErg in place of Air Boxing, keeping its id, branch and music", async () => {
    const h = harness();
    const before = must(h.data().programs.find((p) => p.id === "tpl-varg-18")).template;
    expect(before.plan.kind).toBe("interval");
    const stations = before.plan.kind === "interval" ? before.plan.stations : [];
    expect(stations).toContain(EX.airBoxing);
    script = [
      { calls: [{ name: "get_program", args: { id: "tpl-varg-18" } }, { name: "create_exercise", args: { exercise: skiErg } }] },
      { say: "Swapping the boxing." },
    ];
    await runTurn(h.ctx, "Make the boxing in Varg 18 a SkiErg");
    await Promise.resolve();
    const ski = must(h.data().exercises.find((e) => e.name === "SkiErg"));
    const plan = before.plan.kind === "interval" ? { ...before.plan, stations: stations.map((id) => (id === EX.airBoxing ? ski.id : id)) } : before.plan;
    const program = { name: before.name, description: before.description, level: before.level, plan };
    script = [{ calls: [{ name: "save_program", args: { program, replaces: "tpl-varg-18" } }] }, { say: "Done." }];
    await runTurn(h.ctx, "Yes, save it");
    await Promise.resolve();
    const after = must(h.data().programs.find((p) => p.id === "tpl-varg-18")).template;
    expect(after.plan.kind === "interval" ? after.plan.stations : []).toContain(ski.id);
    expect(after.plan.kind === "interval" ? after.plan.stations : []).not.toContain(EX.airBoxing);
    expect(after.branch).toBe(before.branch);
    expect(after.music).toEqual(before.music);
    expect(templateProblems(after, usableExercises(h.data().exercises))).toEqual([]);
    // The tool result told the model the program in full before the change.
    expect(sent[1]).toContain('"id":"tpl-varg-18"');
  });

  test("a program that names an exercise logged by hand (no animation) does not pass", () => {
    const data = freshData(null);
    const hand = { id: "ex-custom", name: "Thing", category: "cardio" as const, metric: "time" as const, muscles: [], builtIn: false };
    const exercises = [...seedExercises(), hand];
    const t = must(data.programs.find((p) => p.id === "tpl-varg-18")).template;
    const plan = t.plan.kind === "interval" ? { ...t.plan, stations: [hand.id] } : t.plan;
    expect(templateProblems({ ...t, plan }, usableExercises(exercises)).join()).toContain("ex-custom");
  });
});

describe("spoken cues", () => {
  // Spec: MIM-15
  test("a program with an exercise Mímir created is voiced like any other, in the workout voice", async () => {
    const data = freshData(null);
    const made = await checkedExercise(data, skiErg);
    if ("problems" in made) throw new Error(made.problems.join());
    const ski = made.exercise;
    const program = {
      ...must(data.programs.find((p) => p.id === "tpl-varg-18")).template,
      id: "mimir-ski",
      plan: { kind: "interval" as const, stations: [ski.id, EX.pushUp], work: 20, rest: 10, rounds: 2 },
    };
    setLoadedExercises([...data.exercises, ski]);
    setLoadedPrograms([{ id: program.id, template: program, savedAt: "t" }]);
    try {
      const lines = allVoiceLines();
      expect(lines.some((l) => l.role === "workout" && l.text.includes("SkiErg"))).toBe(true);
    } finally {
      setLoadedExercises([]);
      setLoadedPrograms([]);
    }
  });
});
