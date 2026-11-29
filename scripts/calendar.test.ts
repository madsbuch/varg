/** The workout calendar (.spec/calendar.json) and Mímir's planning. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { freshData } from "../src/lib/store";
import { addDays, DAYS_AHEAD, dayOf, entriesOn, isDone, libraryPrograms, movedEntry, withEntry, withoutEntry } from "../src/lib/calendar";
import { chatItems, newChat, runTurn, type TurnContext } from "../src/lib/mimir";
import { EX } from "../src/lib/seed";
import { parseJsonAs } from "../src/lib/schema";
import type { AppData } from "../src/types";
import { must } from "./must";

const NOW = "2026-11-29T08:00:00.000Z";
const today = dayOf(new Date(NOW).getTime());

describe("days", () => {
  test("add across months and years, in local days", () => {
    expect(addDays("2026-11-29", 3)).toBe("2026-12-02");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });

  // Spec: CAL-5
  test("the Den's days ahead follow calendar.days-ahead", () => {
    const Values = z.object({ values: z.array(z.object({ id: z.string(), value: z.unknown() })) });
    const spec = parseJsonAs(Values, readFileSync(join(import.meta.dir, "..", ".spec", "calendar.json"), "utf8"));
    if (!spec.ok) throw new Error(spec.problems.join());
    expect(DAYS_AHEAD).toBe(z.number().parse(must(spec.value.values.find((v) => v.id === "calendar.days-ahead")).value));
  });
});

describe("the calendar", () => {
  // Spec: CAL-3, CAL-6
  test("an entry moves, is done once its session is finished that day, and comes off", () => {
    let d: AppData = { ...freshData(null) };
    d = withEntry(d, { id: "e1", date: today, templateId: "tpl-varg-18", createdAt: NOW });
    expect(isDone(d, must(d.calendar[0]))).toBe(false);
    d = { ...d, sessions: [{ id: "s", name: "Varg 18", date: NOW, finishedAt: NOW, templateId: "tpl-varg-18", entries: [] }] };
    expect(isDone(d, must(d.calendar[0]))).toBe(true);
    d = movedEntry(d, "e1", addDays(today, 2));
    expect(entriesOn(d, today)).toEqual([]);
    expect(isDone(d, must(d.calendar[0]))).toBe(false);
    d = withoutEntry(d, "e1");
    expect(d.calendar).toEqual([]);
    // A program from the Hunt stays when its day goes.
    expect(d.programs.some((p) => p.id === "tpl-varg-18")).toBe(true);
  });
});

/* --------------------------- A fake OpenRouter ----------------------------- */

interface Reply { say?: string; calls?: { name: string; args: unknown }[] }
let script: Reply[] = [];
const results: string[] = [];
const realFetch = globalThis.fetch;
const Sent = z.object({ messages: z.array(z.object({ role: z.string(), content: z.string().nullable() })) });

beforeEach(() => {
  script = [];
  results.length = 0;
  Object.defineProperty(globalThis, "window", { value: globalThis, configurable: true });
  const fake = (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const parsed = parseJsonAs(Sent, typeof init?.body === "string" ? init.body : "{}");
    if (parsed.ok) results.push(...parsed.value.messages.filter((m) => m.role === "tool").map((m) => m.content ?? ""));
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

function harness() {
  let data: AppData = newChat(freshData(null), "c1", NOW);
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

describe("Mímir plans", () => {
  // Spec: CAL-2
  test("a week of programs from the Hunt, shown as a card of its days", async () => {
    const h = harness();
    script = [
      { calls: [{ name: "schedule", args: { entries: [
        { date: addDays(today, 1), templateId: "tpl-ride-z2-40", note: "Aerobic base flush" },
        { date: addDays(today, 3), templateId: "tpl-full-body-emom-20" },
      ] } }] },
      { say: "Planned." },
    ];
    await runTurn(h.ctx, "Plan my week");
    expect(h.data().calendar.map((e) => [e.date, e.templateId, e.note])).toEqual([
      [addDays(today, 1), "tpl-ride-z2-40", "Aerobic base flush"],
      [addDays(today, 3), "tpl-full-body-emom-20", undefined],
    ]);
    const card = chatItems(h.data(), "c1").find((r) => r.body.kind === "calendar");
    expect(card?.body.kind === "calendar" ? card.body.entryIds : []).toEqual(h.data().calendar.map((e) => e.id));
  });

  // Spec: CAL-2, counsel.ACT-5
  test("a plan with a past day or an unknown program saves none of it", async () => {
    const h = harness();
    script = [
      { calls: [{ name: "schedule", args: { entries: [
        { date: addDays(today, 1), templateId: "tpl-ride-z2-40" },
        { date: addDays(today, -1), templateId: "tpl-murph" },
        { date: addDays(today, 2), templateId: "tpl-nope" },
      ] } }] },
      { say: "Fixing." },
    ];
    await runTurn(h.ctx, "Plan");
    expect(h.data().calendar).toEqual([]);
    expect(results.at(-1)).toContain("has passed");
    expect(results.at(-1)).toContain('no program \\"tpl-nope\\"');
  });

  // Spec: CAL-4
  test("a one-off for a day is on the calendar and not in the Hunt, and goes when taken off unused", async () => {
    const h = harness();
    const program = {
      name: "Posterior Chain 45",
      description: "Hinges and pulls.",
      level: "intermediate",
      plan: { kind: "logged", exercises: [EX.deadlift, EX.kettlebellSwing], scheme: "5 × 5 · 3 × 15", estimateMinutes: 45 },
    };
    const tuesday = addDays(today, 2);
    script = [{ calls: [{ name: "save_program", args: { program, day: tuesday, note: "Posterior chain" } }] }, { say: "On Tuesday." }];
    await runTurn(h.ctx, "Tuesday: posterior chain");
    const saved = must(h.data().programs.find((p) => p.template.name === "Posterior Chain 45"));
    expect(saved.oneOff).toBe(true);
    expect(libraryPrograms(h.data().programs).some((p) => p.id === saved.id)).toBe(false);
    const entry = must(entriesOn(h.data(), tuesday)[0]);
    expect([entry.templateId, entry.note]).toEqual([saved.id, "Posterior chain"]);
    script = [{ calls: [{ name: "unschedule", args: { id: entry.id } }] }, { say: "Dropped." }];
    await runTurn(h.ctx, "Drop Tuesday");
    expect(h.data().calendar).toEqual([]);
    expect(h.data().programs.some((p) => p.id === saved.id)).toBe(false);
  });
});
