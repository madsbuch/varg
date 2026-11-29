/**
 * Counsel in Varg (.spec/counsel): Mímir's chats, its loop against a fake
 * OpenRouter, its actions, and the settings' model list. The values the code
 * keeps are checked against the spec, so a changed value fails here.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { EX } from "../src/lib/seed";
import { freshData } from "../src/lib/store";
import {
  answer,
  chatHistory,
  chatItems,
  chatMessages,
  chatTitle,
  cutOff,
  MAX_STEPS,
  newChat,
  nowLine,
  PROFESSION,
  PURPOSE,
  runTurn,
  stop,
  systemPrompt,
  TITLE_LENGTH,
  truncate,
  turnSnapshot,
  withItems,
  withMessages,
  withoutChat,
  type TurnContext,
} from "../src/lib/mimir";
import { describeFailure, missingSetting, networkFailure, perMillion, searchModels, splitName, wireMessages, type ModelInfo } from "../src/lib/openrouter";
import { parseJsonAs } from "../src/lib/schema";
import type { AppData } from "../src/types";
import { must } from "./must";

/* ------------------------------- The spec ---------------------------------- */

const SPEC = join(import.meta.dir, "..", ".spec");
const ValueSchema = z.object({ id: z.string(), value: z.unknown() });
const ItemValues = z.object({ values: z.array(ValueSchema).optional() });
const RootSchema = z.object({
  imports: z.array(z.object({ id: z.string(), values: z.array(z.object({ id: z.string(), value: z.unknown(), reason: z.string() })).optional() })),
});

function specValue(file: string, id: string): unknown {
  const root = parseJsonAs(RootSchema, readFileSync(join(SPEC, "index.json"), "utf8"));
  if (!root.ok) throw new Error(root.problems.join("; "));
  const own = root.value.imports.flatMap((i) => i.values ?? []).find((v) => v.id === id);
  if (own) return own.value;
  const item = parseJsonAs(ItemValues, readFileSync(join(SPEC, file), "utf8"));
  if (!item.ok) throw new Error(item.problems.join("; "));
  return must(item.value.values?.find((v) => v.id === id)).value;
}

describe("the spec's values", () => {
  // Spec: counsel.AGT-3
  test("tool calls per answer follow counsel.max-steps", () => {
    expect(MAX_STEPS).toBe(z.number().parse(specValue("counsel/index.json", "counsel.max-steps")));
  });
  // Spec: counsel.IDN-1, counsel.IDN-2
  test("the profession and purpose follow Varg's values for counsel", () => {
    expect(PROFESSION).toBe(z.string().parse(specValue("counsel/identity.json", "counsel.profession")));
    expect(PURPOSE).toBe(z.string().parse(specValue("counsel/identity.json", "counsel.purpose")));
  });
});

/* --------------------------- A fake OpenRouter ----------------------------- */

interface Sent {
  messages: { role: string; content: string | null }[];
  tool_choice: string;
}
const SentSchema = z.object({
  messages: z.array(z.object({ role: z.string(), content: z.string().nullable() })),
  tool_choice: z.string(),
});

type Reply =
  | { say?: string; calls?: { name: string; args: unknown }[] }
  | { status: number; error: string }
  | "abort";

let script: Reply[] = [];
let sent: Sent[] = [];
const realFetch = globalThis.fetch;

function reply(r: Reply, n: number): Response {
  if (r === "abort") throw new Error("unreachable");
  if ("status" in r) return new Response(JSON.stringify({ error: { message: r.error, code: r.status } }), { status: r.status });
  const calls = (r.calls ?? []).map((c, i) => ({ id: `call-${n}-${i}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }));
  const message = calls.length > 0 ? { role: "assistant", content: r.say ?? null, tool_calls: calls } : { role: "assistant", content: r.say ?? null };
  return new Response(JSON.stringify({ model: "test/served-model", choices: [{ message }] }), { status: 200 });
}

beforeEach(() => {
  script = [];
  sent = [];
  // httpFetch asks the page whether it runs in Tauri; here it is a plain page.
  Object.defineProperty(globalThis, "window", { value: globalThis, configurable: true });
  const fake = (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const body = typeof init?.body === "string" ? init.body : "{}";
    const parsed = parseJsonAs(SentSchema, body);
    if (parsed.ok) sent.push(parsed.value);
    const next = script.shift();
    if (next === undefined) return Promise.reject(new Error("no more scripted replies"));
    if (next === "abort") {
      stop();
      return Promise.reject(new Error("aborted"));
    }
    return Promise.resolve(reply(next, sent.length));
  };
  globalThis.fetch = Object.assign(fake, { preconnect: realFetch.preconnect });
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const settings = { apiKey: "sk-or-test", model: "test/model" };

function harness(initial?: AppData) {
  let data = newChat(initial ?? { ...freshData(null), programs: [] }, "c1", "2026-11-28T08:00:00.000Z");
  const opened: unknown[] = [];
  const ctx: TurnContext = {
    settings,
    chatId: "c1",
    read: () => data,
    update: (fn) => { data = fn(data); },
    open: (t) => { opened.push(t); },
    now: () => "2026-11-28T08:00:00.000Z",
  };
  return { ctx, opened, data: () => data };
}

const circuit = {
  name: "Wolf Circuit",
  description: "Sit-ups, cardio, push-ups.",
  level: "beginner",
  plan: { kind: "interval", stations: [EX.sitUp, EX.runInPlace, EX.pushUp], work: 20, rest: 10, rounds: 3 },
};

/* ------------------------------- The chats --------------------------------- */

describe("chats", () => {
  // Spec: counsel.CHT-1
  test("the model sees only the messages of the chat it answers in", async () => {
    const h = harness();
    h.ctx.update((d) => withMessages(newChat(d, "other", "2026-11-27T08:00:00.000Z"), "other", [{ role: "user", content: "secret from another chat" }]));
    script = [{ say: "Hello." }];
    await runTurn(h.ctx, "Hi");
    const texts = must(sent[0]).messages.map((m) => m.content ?? "");
    expect(texts.some((t) => t.includes("secret from another chat"))).toBe(false);
    expect(texts.at(-1)).toBe("Hi");
  });

  // Spec: counsel.CHT-6
  test("every message, tool call and result is kept, with the model that wrote each answer", async () => {
    const h = harness();
    script = [{ calls: [{ name: "get_records", args: {} }] }, { say: "No records yet." }];
    await runTurn(h.ctx, "Records?");
    const kept = chatMessages(h.data(), "c1");
    expect(kept.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
    for (const m of kept) if (m.role === "assistant") expect(m.model).toBe("test/served-model");
    // What goes back to OpenRouter carries no model field.
    expect(JSON.stringify(wireMessages(kept))).not.toContain("served-model");
  });

  // Spec: counsel.CHT-4
  test("a reopened chat shows its queries", async () => {
    const h = harness();
    script = [{ calls: [{ name: "get_history", args: { days: 14 } }] }, { say: "Done." }];
    await runTurn(h.ctx, "How was my fortnight?");
    expect(chatItems(h.data(), "c1").map((r) => r.body.kind)).toEqual(["user", "query", "mimir"]);
    const q = must(chatItems(h.data(), "c1")[1]).body;
    expect(q.kind === "query" ? q.label : "").toBe("Read the Saga · 14 days");
  });

  // Spec: counsel.CHT-8
  test("a chat is named by Mímir, or by its first message, truncated", async () => {
    const h = harness();
    const long = "Build me a forty minute kettlebell session for Tuesday please";
    h.ctx.update((d) => withItems(d, "c1", [{ kind: "user", text: long }]));
    const chat = must(h.data().mimir.chats[0]);
    expect(chatTitle(h.data(), chat)).toBe(truncate(long));
    expect(truncate(long).length).toBeLessThanOrEqual(TITLE_LENGTH);
    expect(truncate(long).endsWith("…")).toBe(true);
    script = [{ calls: [{ name: "name_chat", args: { title: "Kettlebell Tuesday" } }] }, { say: "On it." }];
    await runTurn(h.ctx, "Go");
    expect(chatTitle(h.data(), must(h.data().mimir.chats[0]))).toBe("Kettlebell Tuesday");
  });

  // Spec: counsel.CHT-2, counsel.CHT-5
  test("the history is newest first, and deleting a chat takes all of it", () => {
    let d = newChat(newChat(freshData(null), "old", "2026-11-01T00:00:00.000Z"), "new", "2026-11-20T00:00:00.000Z");
    d = withMessages(withItems(d, "old", [{ kind: "user", text: "a" }]), "old", [{ role: "user", content: "a" }]);
    d = withItems(d, "new", [{ kind: "user", text: "b" }]);
    expect(chatHistory(d).map((c) => c.id)).toEqual(["new", "old"]);
    d = withoutChat(d, "old");
    expect(d.mimir.chats.map((c) => c.id)).toEqual(["new"]);
    expect(d.mimir.items.map((r) => r.chatId)).toEqual(["new"]);
    expect(d.mimir.messages).toEqual([]);
  });
});

/* -------------------------------- The loop --------------------------------- */

describe("an answer", () => {
  // Spec: counsel.AGT-3
  test(`makes at most ${MAX_STEPS} tool calls, then answers with what it found`, async () => {
    const h = harness();
    script = [
      ...Array.from({ length: 7 }, () => ({ calls: [{ name: "get_records", args: {} }, { name: "get_readiness", args: {} }, { name: "list_workouts", args: {} }] })),
      { say: "Here is what I found." },
    ];
    await runTurn(h.ctx, "Dig deep");
    const tools = chatMessages(h.data(), "c1").filter((m) => m.role === "tool");
    const ran = tools.filter((m) => !m.content.includes("not run"));
    expect(ran.length).toBe(MAX_STEPS);
    // Every call gets a result, so the history stays one the model accepts.
    expect(tools.length).toBe(21);
    const last = must(sent.at(-1));
    expect(last.tool_choice).toBe("none");
    expect(chatItems(h.data(), "c1").at(-1)?.body).toEqual({ kind: "mimir", text: "Here is what I found." });
  });

  // Spec: counsel.ACT-4, counsel.ACT-2
  test("a program the owner asked for is saved at once, with the same checks", async () => {
    const h = harness();
    script = [{ calls: [{ name: "save_program", args: { program: circuit } }] }, { say: "Saved." }];
    await runTurn(h.ctx, "Save me a sit-up circuit");
    expect(h.data().programs.map((p) => p.template.name)).toEqual(["Wolf Circuit"]);
    const card = chatItems(h.data(), "c1").find((r) => r.body.kind === "program");
    expect(card?.body.kind === "program" && card.body.saved).toBe(true);
  });

  // Spec: counsel.ACT-5
  test("a program with a problem saves nothing, and the model is told why", async () => {
    const h = harness();
    const broken = { ...circuit, plan: { ...circuit.plan, stations: ["ex-moon-walk"] } };
    script = [{ calls: [{ name: "save_program", args: { program: broken } }] }, { say: "Let me fix that." }];
    await runTurn(h.ctx, "Save it");
    expect(h.data().programs).toEqual([]);
    const result = chatMessages(h.data(), "c1").find((m) => m.role === "tool");
    expect(result?.content).toContain("unknown exercises: ex-moon-walk");
  });

  // Spec: counsel.ACT-3
  test("Mímir's own idea is a card the owner saves, never saved by itself", async () => {
    const h = harness();
    script = [{ calls: [{ name: "propose_program", args: { program: circuit } }] }, { say: "Try this." }];
    await runTurn(h.ctx, "Any ideas?");
    expect(h.data().programs).toEqual([]);
    const card = chatItems(h.data(), "c1").find((r) => r.body.kind === "program");
    expect(card?.body.kind === "program" && card.body.saved).toBeUndefined();
  });

  // Spec: counsel.ACT-6
  test("can open a screen or a workout", async () => {
    const h = harness(freshData(null));
    script = [{ calls: [{ name: "open", args: { screen: "records" } }, { name: "open", args: { workoutId: "tpl-murph" } }] }, { say: "There." }];
    await runTurn(h.ctx, "Show me");
    expect(h.opened).toEqual([{ screen: "records" }, { workoutId: "tpl-murph" }]);
  });

  // Spec: counsel.AGT-2
  test("a stop keeps what was written and changed before it", async () => {
    const h = harness();
    script = [{ say: "Saving it.", calls: [{ name: "save_program", args: { program: circuit } }] }, "abort"];
    await answer(h.ctx, "c1", "Save me a circuit");
    expect(h.data().programs.length).toBe(1);
    expect(chatItems(h.data(), "c1").map((r) => r.body.kind)).toEqual(["user", "mimir", "program"]);
    const chat = must(h.data().mimir.chats[0]);
    expect(chat.answering).toBe(false);
    expect(turnSnapshot().failure).toBeNull();
  });

  // Spec: counsel.AGT-6, counsel.AGT-4
  test("an answer that is ended says so, keeps what it did, and carries on", async () => {
    const h = harness();
    script = [{ calls: [{ name: "get_records", args: {} }] }, { status: 429, error: "Rate limit exceeded" }];
    await answer(h.ctx, "c1", "Records?");
    const failed = turnSnapshot();
    expect(failed.failure?.text).toContain("rate limit");
    const chat = must(h.data().mimir.chats[0]);
    expect(cutOff(chat, failed)).toBe(true);
    expect(chatMessages(h.data(), "c1").map((m) => m.role)).toEqual(["user", "assistant", "tool"]);
    script = [{ say: "No records yet." }];
    await answer(h.ctx, "c1");
    expect(must(h.data().mimir.chats[0]).answering).toBe(false);
    expect(chatMessages(h.data(), "c1").map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
    // Carrying on sends no new message from the owner.
    expect(must(sent.at(-1)).messages.filter((m) => m.role === "user").length).toBe(1);
  });
});

/* ------------------------------ Identity ----------------------------------- */

describe("identity", () => {
  // Spec: counsel.IDN-1, counsel.IDN-2, counsel.IDN-3, counsel.IDN-4
  test("the instructions give the profession, purpose, data, model, and the owner's date and time", () => {
    const prompt = systemPrompt(freshData(null), "test/model", new Date("2026-11-28T12:34:00Z"));
    expect(prompt).toContain(`You are ${PROFESSION}`);
    // It names itself when asked, and never opens an answer with it.
    expect(prompt).toContain("never introduce yourself");
    expect(prompt).not.toContain("introduce yourself as");
    expect(prompt).toContain(PURPOSE);
    expect(prompt).toContain("THE DATA.");
    expect(prompt).toContain("You are an AI, the model test/model");
    expect(prompt).toContain("language the owner writes in");
    // In the owner's zone, not UTC: 12:34 UTC is 13:34 in Copenhagen.
    const line = nowLine(new Date("2026-11-28T12:34:00Z"), "Europe/Copenhagen");
    for (const part of ["Saturday", "28 November 2026", "13:34", "(Europe/Copenhagen)"]) expect(line).toContain(part);
  });
});

/* ------------------------------ Settings ----------------------------------- */

describe("settings", () => {
  // Spec: counsel.AGT-1
  test("the chat says what is missing", () => {
    expect(missingSetting({ apiKey: "", model: "" })).toBe("No OpenRouter key");
    expect(missingSetting({ apiKey: "sk", model: "" })).toBe("No model");
    expect(missingSetting({ apiKey: "sk", model: "a/b" })).toBeNull();
  });

  // Spec: counsel.AGT-4
  test("failures are told apart, each with what to do", () => {
    expect(describeFailure(401, "No auth credentials found").kind).toBe("key");
    expect(describeFailure(402, "Insufficient credits").kind).toBe("credit");
    expect(describeFailure(429, "Rate limit exceeded").kind).toBe("rate");
    expect(describeFailure(404, "No endpoints found that support tool use").kind).toBe("model");
    expect(describeFailure(400, "foo/bar is not a valid model ID").kind).toBe("model");
    expect(networkFailure(new Error("dns")).kind).toBe("network");
    for (const e of [describeFailure(401, ""), describeFailure(402, ""), describeFailure(429, ""), describeFailure(404, ""), networkFailure("x")]) {
      expect(e.message).toContain(" · ");
    }
  });

  // Spec: counsel.SET-4, counsel.SET-5
  test("each model has a name, a provider and its prices; the list searches both", () => {
    expect(splitName("anthropic/claude-sonnet-5.5", "Anthropic: Claude Sonnet 5.5")).toEqual({ provider: "Anthropic", name: "Claude Sonnet 5.5" });
    expect(splitName("acme/x", "X")).toEqual({ provider: "acme", name: "X" });
    expect(perMillion("0.000003")).toBeCloseTo(3);
    expect(perMillion("-1")).toBeUndefined();
    const models: ModelInfo[] = [
      { id: "anthropic/claude", name: "Claude", provider: "Anthropic", inPerM: 3, outPerM: 15, tools: true, vision: false },
      { id: "openai/gpt", name: "GPT", provider: "OpenAI", inPerM: 1, outPerM: 4, tools: true, vision: false },
    ];
    expect(searchModels(models, "anthropic").map((m) => m.id)).toEqual(["anthropic/claude"]);
    expect(searchModels(models, "gpt").map((m) => m.id)).toEqual(["openai/gpt"]);
    expect(searchModels(models, "").length).toBe(2);
  });
});

/* ------------------------- Off screen (AGT-5) ------------------------------ */

/** A page whose visibility the test sets, as Android does when another app comes on screen. */
function fakePage() {
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  Object.defineProperty(globalThis, "document", { value: page, configurable: true });
  return {
    leave: () => { page.visibilityState = "hidden"; page.dispatchEvent(new Event("visibilitychange")); },
    back: () => { page.visibilityState = "visible"; page.dispatchEvent(new Event("visibilitychange")); },
    gone: () => { Reflect.deleteProperty(globalThis, "document"); },
  };
}

describe("an answer off screen", () => {
  // Spec: counsel.AGT-5
  test("holds the app in the foreground while it runs, and lets go after", async () => {
    const h = harness();
    const holds: boolean[] = [];
    script = [{ calls: [{ name: "get_records", args: {} }] }, { say: "Done." }];
    await answer({ ...h.ctx, hold: (on) => { holds.push(on); return Promise.resolve(null); } }, "c1", "Records?");
    expect(holds).toEqual([true, false]);
    expect(turnSnapshot().background).toBeNull();
  });

  // Spec: MIM-14, counsel.AGT-6
  test("one that fails after Varg went off screen carries on by itself when Varg is back, once", async () => {
    const page = fakePage();
    try {
      const h = harness();
      script = [{ calls: [{ name: "get_records", args: {} }] }, { status: 500, error: "connection reset" }];
      const running = answer(h.ctx, "c1", "Records?");
      page.leave();
      await running;
      // No failure shown: it waits for Varg to come back.
      expect(turnSnapshot().failure).toBeNull();
      expect(must(h.data().mimir.chats[0]).answering).toBe(true);
      script = [{ say: "No records yet." }];
      page.back();
      for (let i = 0; i < 20 && must(h.data().mimir.chats[0]).answering; i++) await new Promise((r) => setTimeout(r, 5));
      expect(must(h.data().mimir.chats[0]).answering).toBe(false);
      expect(chatItems(h.data(), "c1").at(-1)?.body).toEqual({ kind: "mimir", text: "No records yet." });
    } finally {
      page.gone();
    }
  });

  test("a failure on screen still shows, with Retry", async () => {
    const page = fakePage();
    try {
      const h = harness();
      script = [{ status: 500, error: "boom" }];
      await answer(h.ctx, "c1", "Hi");
      expect(turnSnapshot().failure?.text).toContain("boom");
    } finally {
      page.gone();
    }
  });
});
