/** The training thesis (.spec/thesis.json) and the document library (.spec/library.json). */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { freshData } from "../src/lib/store";
import { chatItems, newChat, runTurn, systemPrompt, type TurnContext } from "../src/lib/mimir";
import { currentThesis, THESIS_LENGTH, thesisVersions, withThesis } from "../src/lib/thesis";
import { libraryOrder, markers, MAX_DOC_BYTES, readAnswer, withDocument } from "../src/lib/documents";
import { parseJsonAs } from "../src/lib/schema";
import type { AppData, LibraryDocument } from "../src/types";
import { must } from "./must";

const Values = z.object({ values: z.array(z.object({ id: z.string(), value: z.unknown() })) });
function value(part: string, id: string): unknown {
  const item = parseJsonAs(Values, readFileSync(join(import.meta.dir, "..", ".spec", part), "utf8"));
  if (!item.ok) throw new Error(item.problems.join("; "));
  return must(item.value.values.find((v) => v.id === id)).value;
}

const doc = (over: Partial<LibraryDocument>): LibraryDocument => ({
  id: "d", createdAt: "2026-11-29T08:00:00.000Z", title: "Blood panel", kind: "lab", filename: "p.pdf", mediaType: "application/pdf", values: [], status: "ready", ...over,
});

describe("the spec's values", () => {
  test("thesis.max-length and library.max-bytes", () => {
    expect(THESIS_LENGTH).toBe(z.number().parse(value("thesis.json", "thesis.max-length")));
    expect(MAX_DOC_BYTES).toBe(z.number().parse(value("library.json", "library.max-bytes")));
  });
});

describe("the thesis", () => {
  // Spec: THS-1, THS-2
  test("every edit is a new version; the newest is followed; saying the same again keeps nothing", () => {
    const d0 = freshData(null);
    const a = withThesis(d0, { title: "Engine first", body: "- Zone 2 is recovery", reason: "Asked" }, "mimir", "t1", "2026-11-29T08:00:00.000Z");
    if ("problem" in a) throw new Error(a.problem);
    const b = withThesis(a.data, { title: "Engine first", body: "- Zone 2 is recovery\n- No leg lifting" }, "you", "t2", "2026-11-29T09:00:00.000Z");
    if ("problem" in b) throw new Error(b.problem);
    expect(currentThesis(b.data)?.id).toBe("t2");
    expect(thesisVersions(b.data).map((v) => [v.n, v.editedBy])).toEqual([[1, "mimir"], [2, "you"]]);
    const same = withThesis(b.data, { title: "Engine first", body: "- Zone 2 is recovery\n- No leg lifting  " }, "mimir", "t3", "x");
    expect("unchanged" in same && same.unchanged).toBe(true);
  });

  test("an empty or overlong thesis is refused with why", () => {
    const d = freshData(null);
    expect(withThesis(d, { title: "", body: "x" }, "mimir", "t", "n")).toEqual({ problem: "The thesis needs a title" });
    const long = withThesis(d, { title: "T", body: "x".repeat(THESIS_LENGTH + 1) }, "mimir", "t", "n");
    expect("problem" in long ? long.problem : "").toContain(`at most ${THESIS_LENGTH}`);
  });
});

describe("reading a document", () => {
  // Spec: DOC-2
  test("the model's JSON, fences and all, becomes the stored shape, values as printed", () => {
    const r = readAnswer('```json\n{"title":"Blood panel","kind":"LAB","document_date":"2026-11-20","summary":"Ferritin low.","values":[{"name":"Ferritin","value":18,"unit":"µg/L","reference":"30-400","flag":"low"},{"name":"CRP","value":"<5","unit":null,"flag":"weird"},{"name":"","value":"1"}]}\n```');
    expect(r).toEqual({
      title: "Blood panel", kind: "lab", documentDate: "2026-11-20", summary: "Ferritin low.",
      values: [
        { name: "Ferritin", value: "18", unit: "µg/L", reference: "30-400", flag: "low" },
        { name: "CRP", value: "<5", unit: "", reference: "", flag: "unknown" },
      ],
    });
  });

  test("a date that is no date is left out, never guessed; an answer that is no reading says so", () => {
    expect(readAnswer('{"title":"Letter","kind":"note","document_date":"last week","values":[]}').documentDate).toBeUndefined();
    expect(() => readAnswer("I cannot read this.")).toThrow("not usable");
  });

  test("the library is ordered by the day each is about", () => {
    const d = [doc({ id: "a", documentDate: "2026-01-01" }), doc({ id: "b", documentDate: "2026-06-01" }), doc({ id: "c", createdAt: "2026-03-01T00:00:00Z" })];
    expect(libraryOrder(d).map((x) => x.id)).toEqual(["b", "c", "a"]);
  });
});

describe("markers", () => {
  // Spec: DOC-6
  test("a value measured in several documents is one series; another unit is another; '<5' is not a point", () => {
    const docs = [
      doc({ id: "a", documentDate: "2026-01-10", values: [
        { name: "Ferritin", value: "40", unit: "µg/L", reference: "30-400", flag: "normal" },
        { name: "CRP", value: "<5", unit: "mg/L", reference: "", flag: "unknown" },
      ] }),
      doc({ id: "b", documentDate: "2026-11-20", values: [
        { name: "ferritin", value: "18", unit: "µg/L", reference: "30-400", flag: "low" },
        { name: "Ferritin", value: "1,8", unit: "nmol/L", reference: "", flag: "unknown" },
      ] }),
      doc({ id: "c", documentDate: "2026-12-01", status: "pending", values: [{ name: "Ferritin", value: "99", unit: "µg/L", reference: "", flag: "normal" }] }),
    ];
    const m = markers(docs);
    const ferritin = must(m.find((x) => x.unit === "µg/L"));
    expect(ferritin.points).toEqual([["2026-01-10", 40], ["2026-11-20", 18]]);
    expect(ferritin).toMatchObject({ latest: "18", flag: "low", latestDay: "2026-11-20" });
    expect(must(m.find((x) => x.unit === "nmol/L")).points).toEqual([["2026-11-20", 1.8]]);
    expect(must(m.find((x) => x.name === "CRP")).points).toEqual([]);
  });
});

/* ------------------------------ With Mímir --------------------------------- */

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
  Reflect.set(globalThis, "fetch", fake);
});
afterEach(() => {
  Reflect.set(globalThis, "fetch", realFetch);
});

function harness(start: AppData = freshData(null)) {
  let data: AppData = newChat(newChat({ ...start, programs: [] }, "c1", "2026-11-29T08:00:00.000Z"), "c2", "2026-11-29T09:00:00.000Z");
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

describe("Mímir and the thesis", () => {
  // Spec: THS-2, THS-3
  test("written in one chat, carried in full by every chat, shown as a card", async () => {
    const h = harness();
    script = [{ calls: [{ name: "write_thesis", args: { title: "Engine on upper strength", body: "## Rules\n- No leg lifting\n- Zone 2 days are recovery", reason: "Owner set the gym order" } }] }, { say: "Skrevet." }];
    await runTurn(h.ctx("c1"), "Skriv det ned som vores tese");
    const v = must(currentThesis(h.data()));
    expect(v.editedBy).toBe("mimir");
    expect(chatItems(h.data(), "c1").some((r) => r.body.kind === "thesis" && r.body.versionId === v.id)).toBe(true);
    script = [{ say: "Efter tesen." }];
    await runTurn(h.ctx("c2"), "Hvad i dag?");
    expect(systems.at(-1)).toContain("# Engine on upper strength");
    expect(systems.at(-1)).toContain("- No leg lifting");
  });

  test("without a thesis, the instructions say so", () => {
    expect(systemPrompt(freshData(null), "test/m")).toContain("There is no thesis yet");
  });
});

describe("Mímir and the documents", () => {
  // Spec: DOC-5
  test("the index names what is out of range; get_document gives every value", async () => {
    const start = withDocument(freshData(null), doc({ id: "doc-1", documentDate: "2026-11-20", values: [
      { name: "Ferritin", value: "18", unit: "µg/L", reference: "30-400", flag: "low" },
      { name: "Hb", value: "9.1", unit: "mmol/L", reference: "8.3-10.5", flag: "normal" },
    ] }));
    expect(systemPrompt(start, "test/m")).toContain("[doc-1] 2026-11-20 · Blood panel (lab) · 2 values; out of range: Ferritin 18 µg/L (low)");
    const h = harness(start);
    script = [{ calls: [{ name: "get_document", args: { id: "doc-1" } }] }, { say: "Ferritin er lav." }];
    await runTurn(h.ctx("c1"), "Hvad siger blodprøven?");
    const tool = h.data().mimir.messages.find((m) => m.body.role === "tool");
    const content = tool?.body.role === "tool" ? tool.body.content : "";
    expect(content).toContain("\"Hb\"");
    expect(content).toContain("8.3-10.5");
  });
});
