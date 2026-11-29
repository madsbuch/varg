/** Mímir's memories (.spec/mimir.json, MIM-9 to MIM-13): notes about the owner every chat shares. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { freshData } from "../src/lib/store";
import { chatItems, MAX_MEMORIES, MEMORY_LENGTH, newChat, runTurn, systemPrompt, withMemory, withoutMemory, type TurnContext } from "../src/lib/mimir";
import { parseJsonAs } from "../src/lib/schema";
import type { AppData } from "../src/types";
import { must } from "./must";

const Values = z.object({ values: z.array(z.object({ id: z.string(), value: z.unknown() })) });
function value(id: string): unknown {
  const item = parseJsonAs(Values, readFileSync(join(import.meta.dir, "..", ".spec", "mimir.json"), "utf8"));
  if (!item.ok) throw new Error(item.problems.join("; "));
  return must(item.value.values.find((v) => v.id === id)).value;
}

// Spec: MIM-13
describe("the limits", () => {
  test("follow mimir.memory-length and mimir.memories", () => {
    expect(MEMORY_LENGTH).toBe(z.number().parse(value("mimir.memory-length")));
    expect(MAX_MEMORIES).toBe(z.number().parse(value("mimir.memories")));
  });

  test("an empty, too long or repeated memory is refused, and so is one past the last", () => {
    const d = freshData(null);
    expect("problem" in withMemory(d, "m", "  ", "t")).toBe(true);
    expect("problem" in withMemory(d, "m", "x".repeat(MEMORY_LENGTH + 1), "t")).toBe(true);
    const one = withMemory(d, "m1", "Left knee is bad", "t");
    if ("problem" in one) throw new Error(one.problem);
    expect("problem" in withMemory(one.data, "m2", "left knee is BAD", "t")).toBe(true);
    let full: AppData = d;
    for (let i = 0; i < MAX_MEMORIES; i++) {
      const next = withMemory(full, `m${i}`, `note ${i}`, "t");
      if ("problem" in next) throw new Error(next.problem);
      full = next.data;
    }
    const over = withMemory(full, "over", "one more", "t");
    expect("problem" in over ? over.problem : "").toContain("forget one first");
    expect(withoutMemory(full, "m0").mimir.memories.length).toBe(MAX_MEMORIES - 1);
  });
});

/* --------------------------- A fake OpenRouter ----------------------------- */

interface Reply { say?: string; calls?: { name: string; args: unknown }[] }
let script: Reply[] = [];
const systems: string[] = [];
const realFetch = globalThis.fetch;
const Sent = z.object({ messages: z.array(z.object({ role: z.string(), content: z.string().nullable() })) });

beforeEach(() => {
  script = [];
  systems.length = 0;
  Object.defineProperty(globalThis, "window", { value: globalThis, configurable: true });
  const fake = (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const parsed = parseJsonAs(Sent, typeof init?.body === "string" ? init.body : "{}");
    if (parsed.ok) systems.push(parsed.value.messages.find((m) => m.role === "system")?.content ?? "");
    const next = script.shift();
    if (next === undefined) return Promise.reject(new Error("no more scripted replies"));
    const calls = (next.calls ?? []).map((c, i) => ({ id: `c-${systems.length}-${i}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }));
    const message = calls.length > 0 ? { role: "assistant", content: next.say ?? null, tool_calls: calls } : { role: "assistant", content: next.say ?? null };
    return Promise.resolve(new Response(JSON.stringify({ model: "test/m", choices: [{ message }] }), { status: 200 }));
  };
  globalThis.fetch = Object.assign(fake, { preconnect: realFetch.preconnect });
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

function harness() {
  let data: AppData = newChat(newChat({ ...freshData(null), programs: [] }, "c1", "2026-11-29T08:00:00.000Z"), "c2", "2026-11-29T09:00:00.000Z");
  const ctx = (chatId: string): TurnContext => ({
    settings: { apiKey: "sk-or-test", model: "test/m" },
    chatId,
    read: () => data,
    update: (fn) => { data = fn(data); },
    open: () => undefined,
    now: () => "2026-11-29T08:00:00.000Z",
  });
  return { ctx, data: () => data };
}

describe("memories", () => {
  // Spec: MIM-9, MIM-10, MIM-11
  test("one remembered in a chat is in every other chat's instructions, and shows where it was saved", async () => {
    const h = harness();
    script = [{ calls: [{ name: "remember", args: { text: "Venstre knæ er ømt: ingen hop" } }] }, { say: "Noteret." }];
    await runTurn(h.ctx("c1"), "Husk at mit venstre knæ er ømt, ingen hop");
    const memory = must(h.data().mimir.memories[0]);
    expect(memory.text).toBe("Venstre knæ er ømt: ingen hop");
    expect(chatItems(h.data(), "c1").some((r) => r.body.kind === "memory" && !r.body.forgot && r.body.memoryId === memory.id)).toBe(true);

    script = [{ say: "Uden hop i dag." }];
    await runTurn(h.ctx("c2"), "Hvad skal jeg træne?");
    expect(systems.at(-1)).toContain(`[${memory.id}] Venstre knæ er ømt: ingen hop`);
    // The other chat's messages do not come with it: only the memory does.
    expect(systems.at(-1)).not.toContain("Husk at mit venstre knæ");
  });

  test("forget removes it, says so in the chat, and the next instructions no longer carry it", async () => {
    const h = harness();
    const made = withMemory(h.data(), "memory-1", "Prefers kettlebells", "2026-11-29T08:00:00.000Z");
    if ("problem" in made) throw new Error(made.problem);
    h.ctx("c1").update(() => made.data);
    script = [{ calls: [{ name: "forget", args: { id: "memory-1" } }] }, { say: "Glemt." }];
    await runTurn(h.ctx("c1"), "Glem det med kettlebells");
    expect(h.data().mimir.memories).toEqual([]);
    expect(chatItems(h.data(), "c1").some((r) => r.body.kind === "memory" && r.body.forgot)).toBe(true);
    expect(systemPrompt(h.data(), "test/m")).toContain("(none yet)");
  });

  // Spec: MIM-11
  test("remembering is Mímir's own: the instructions never wait for the word", () => {
    const prompt = systemPrompt(freshData(null), "test/m");
    expect(prompt).toContain("Remembering is yours to do");
    expect(prompt).toContain("without asking");
    expect(prompt).not.toContain("only if they agree");
  });

  test("a memory that breaks a limit is not saved, and the model is told why", async () => {
    const h = harness();
    script = [{ calls: [{ name: "remember", args: { text: "x".repeat(MEMORY_LENGTH + 5) } }] }, { say: "Kortere." }];
    await runTurn(h.ctx("c1"), "Husk alt");
    expect(h.data().mimir.memories).toEqual([]);
    const tool = h.data().mimir.messages.find((m) => m.body.role === "tool");
    expect(tool?.body.role === "tool" ? tool.body.content : "").toContain(`at most ${MEMORY_LENGTH}`);
  });
});
