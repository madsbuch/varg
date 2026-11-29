/**
 * OpenRouter: the LLM gateway behind Mímir, the in-app trainer. The owner's
 * own key, any model; the owner picks the model in Skipan → Mímir
 * (Spec: counsel.SET-1, counsel.SET-3).
 *
 * OpenAI-style chat completions with tool calls, non-streaming: Mímir's
 * turns are short and every tool result has to land before the next call
 * anyway. Thin and loud like kie.ts: every refusal carries OpenRouter's own
 * message, never a generic "failed". Every answer is decoded strictly
 * (decode.ts) before the app uses any of it.
 */
import { noteUnreadable } from "./diagnostics";
import type { ChatMessage } from "../types";
import { errorText, httpFetch } from "./http";
import { z } from "zod";
import { parseJsonAs } from "./schema";
import { kvRead, kvSet } from "./kv";

const BASE = "https://openrouter.ai/api/v1";
const SETTINGS_KEY = "varg.mimir.settings.v1";

export interface MimirSettings {
  apiKey: string;
  /** Empty until the owner picks one: there is no default (Spec: counsel.SET-3). */
  model: string;
  /** The model that reads documents (images, PDFs); empty: Mímir's own (Spec: DOC-2). */
  readModel?: string;
}

/** The stored settings. Unreadable or missing fields fall back, field by field. */
export function loadMimirSettings(): MimirSettings {
  const stored = kvRead(SETTINGS_KEY, z.strictObject({ apiKey: z.string(), model: z.string(), readModel: z.string().optional() }));
  return { apiKey: stored?.apiKey.trim() ?? "", model: stored?.model.trim() ?? "", readModel: stored?.readModel?.trim() ?? "" };
}

export function saveMimirSettings(s: MimirSettings): void {
  kvSet(SETTINGS_KEY, JSON.stringify({ apiKey: s.apiKey.trim(), model: s.model.trim(), readModel: s.readModel?.trim() ?? "" }));
}

/** The model documents are read with: the reading model, else Mímir's. */
export function readingModel(s: MimirSettings): string {
  return s.readModel !== undefined && s.readModel !== "" ? s.readModel : s.model;
}

/** What still keeps Mímir from answering, as a label; null when nothing does. */
// Spec: counsel.AGT-1
export function missingSetting(s: MimirSettings): "No OpenRouter key" | "No model" | null {
  if (s.apiKey.trim() === "") return "No OpenRouter key";
  if (s.model.trim() === "") return "No model";
  return null;
}

export interface ToolSpec {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

/*
 * OpenRouter's answers, as far as Varg reads them. Not strict: OpenRouter
 * adds fields (refusal, reasoning, usage…) that Varg has no use for; every
 * field that is read is typed, and the message is copied into the stored
 * shape field by field.
 */
const ErrorAnswerSchema = z.object({
  error: z.object({ message: z.string().nullish(), code: z.union([z.number(), z.string()]).nullish() }).nullish(),
});
const AnswerSchema = z.object({
  model: z.string().nullish(),
  choices: z.array(
    z.object({
      message: z.object({
        role: z.literal("assistant"),
        content: z.string().nullish(),
        tool_calls: z
          .array(z.object({ id: z.string().min(1), type: z.literal("function"), function: z.object({ name: z.string().min(1), arguments: z.string() }) }))
          .nullish(),
      }),
    }),
  ),
});
const PriceSchema = z.string().nullish();
const ModelListSchema = z.object({
  data: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().nullish(),
      supported_parameters: z.array(z.string()).nullish(),
      architecture: z.object({ input_modalities: z.array(z.string()).nullish() }).nullish(),
      pricing: z.object({ prompt: PriceSchema, completion: PriceSchema }).nullish(),
    }),
  ),
});
const KeyAnswerSchema = z.object({ data: z.object({ label: z.string().nullish() }) });

/** Why a request failed, told apart, and what to do about it (Spec: counsel.AGT-4). */
export type FailureKind = "key" | "credit" | "rate" | "model" | "network" | "other";

export class OpenRouterError extends Error {
  constructor(message: string, readonly kind: FailureKind) {
    super(message);
  }
}

/** Every failure in plain words: what happened · what to do. */
// Spec: counsel.AGT-4
export function describeFailure(status: number, detail: string): OpenRouterError {
  const d = detail.trim() === "" ? "" : ` (${detail.trim().slice(0, 160)})`;
  const modelGone = /model|endpoint|provider/i.test(detail) && (status === 400 || status === 404 || status === 503);
  if (status === 401 || status === 403) return new OpenRouterError(`OpenRouter did not accept the key${d} · check it in Skipan → Mímir`, "key");
  if (status === 402) return new OpenRouterError(`OpenRouter credit has run out${d} · add credit at openrouter.ai`, "credit");
  if (status === 429) return new OpenRouterError(`OpenRouter rate limit${d} · wait a minute, then retry`, "rate");
  if (status === 404 || modelGone) return new OpenRouterError(`The model is not available${d} · pick another in Skipan → Mímir`, "model");
  return new OpenRouterError(`OpenRouter refused (${status})${d} · retry, or pick another model`, "other");
}

/** A request that never got an answer: the phone is offline, or OpenRouter is unreachable. */
export function networkFailure(e: unknown): OpenRouterError {
  return new OpenRouterError(`No connection to OpenRouter (${errorText(e)}) · retry when online`, "network");
}

async function send(url: string, init?: RequestInit): Promise<Response> {
  try {
    return await httpFetch(url, init);
  } catch (e) {
    // A Stop is not a failure: let the abort through as it is.
    if (init?.signal?.aborted === true) throw e;
    throw networkFailure(e);
  }
}

async function refusal(res: Response): Promise<OpenRouterError | null> {
  const raw = await res.text().catch(() => "");
  const failed = parseJsonAs(ErrorAnswerSchema, raw, "response");
  const error = failed.ok ? failed.value.error : undefined;
  if (res.ok && !error) return null;
  const status = res.ok ? (typeof error?.code === "number" ? error.code : 500) : res.status;
  return describeFailure(status, error?.message ?? raw.slice(0, 200));
}

type AssistantMessage = Extract<ChatMessage, { role: "assistant" }>;

/** What OpenRouter is sent: the stored history without what only Varg keeps (the model that wrote each answer). */
export function wireMessages(messages: readonly ChatMessage[]) {
  return messages.map((m) =>
    m.role !== "assistant" ? m : m.tool_calls ? { role: m.role, content: m.content, tool_calls: m.tool_calls } : { role: m.role, content: m.content },
  );
}

/**
 * One completion. Returns the assistant message as it goes into the history,
 * with the model that wrote it. `tools: "none"` answers without calling any.
 */
export async function complete(
  settings: MimirSettings,
  messages: readonly ChatMessage[],
  tools: ToolSpec[],
  signal?: AbortSignal,
  toolChoice: "auto" | "none" = "auto",
): Promise<AssistantMessage> {
  const missing = missingSetting(settings);
  if (missing !== null) throw new OpenRouterError(`${missing} · Skipan → Mímir`, missing === "No model" ? "model" : "key");
  const res = await send(`${BASE}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${settings.apiKey.trim()}`,
      "Content-Type": "application/json",
      "X-Title": "Varg",
    },
    body: JSON.stringify({ model: settings.model, messages: wireMessages(messages), tools, tool_choice: toolChoice }),
    signal: signal ?? null,
  });
  const raw = await res.clone().text().catch(() => "");
  const refused = await refusal(res);
  if (refused) throw refused;
  const answer = parseJsonAs(AnswerSchema, raw, "response");
  if (!answer.ok) {
    noteUnreadable("An OpenRouter answer", raw);
    throw new OpenRouterError(`OpenRouter answered in an unexpected shape: ${answer.problems.slice(0, 3).join("; ")} · retry`, "other");
  }
  const first = answer.value.choices[0];
  if (!first) throw new OpenRouterError("OpenRouter answered with no choices · retry", "other");
  const m = first.message;
  const model = answer.value.model ?? settings.model;
  const calls = (m.tool_calls ?? []).map((c) => ({ id: c.id, type: c.type, function: { name: c.function.name, arguments: c.function.arguments } }));
  // Exactly the stored shape (ChatMessageSchema): what OpenRouter adds is dropped here.
  return calls.length > 0
    ? { role: "assistant", content: m.content ?? null, tool_calls: calls, model }
    : { role: "assistant", content: m.content ?? null, model };
}

/**
 * One question about a file: the system's instructions, the owner's words,
 * and the file as a data URL (an image, or a PDF that OpenRouter parses).
 * Returns the answer's text.
 */
// Spec: DOC-2
export async function askAboutFile(
  settings: MimirSettings,
  model: string,
  system: string,
  text: string,
  file: { dataUrl: string; mediaType: string; filename: string },
): Promise<string> {
  if (settings.apiKey.trim() === "") throw new OpenRouterError("No OpenRouter key · Skipan → Mímir", "key");
  if (model.trim() === "") throw new OpenRouterError("No model · Skipan → Mímir", "model");
  const part = file.mediaType === "application/pdf"
    ? { type: "file", file: { filename: file.filename, file_data: file.dataUrl } }
    : { type: "image_url", image_url: { url: file.dataUrl } };
  const res = await send(`${BASE}/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${settings.apiKey.trim()}`, "Content-Type": "application/json", "X-Title": "Varg" },
    body: JSON.stringify({
      model,
      messages: [{ role: "system", content: system }, { role: "user", content: [{ type: "text", text }, part] }],
    }),
  });
  const raw = await res.clone().text().catch(() => "");
  const refused = await refusal(res);
  if (refused) throw refused;
  const answer = parseJsonAs(AnswerSchema, raw, "response");
  if (!answer.ok) throw new OpenRouterError(`OpenRouter answered in an unexpected shape: ${answer.problems.slice(0, 3).join("; ")}`, "other");
  const content = answer.value.choices[0]?.message.content;
  if (content === undefined || content === null || content.trim() === "") throw new OpenRouterError("The model returned nothing for the document", "other");
  return content;
}

/** Check a key with OpenRouter: accepted, or why not (Spec: counsel.SET-2). */
export async function checkKey(apiKey: string): Promise<{ ok: true; label: string | undefined } | { ok: false; why: string }> {
  try {
    const res = await send(`${BASE}/key`, { headers: { Authorization: `Bearer ${apiKey.trim()}` } });
    const raw = await res.clone().text().catch(() => "");
    const refused = await refusal(res);
    if (refused) return { ok: false, why: refused.message };
    const answer = parseJsonAs(KeyAnswerSchema, raw, "key");
    return answer.ok ? { ok: true, label: answer.value.data.label ?? undefined } : { ok: false, why: answer.problems.join("; ") };
  } catch (e) {
    return { ok: false, why: errorText(e) };
  }
}

export interface ModelInfo {
  id: string;
  /** The model's own name, without its provider ("Claude Sonnet 4.5"). */
  name: string;
  /** Who makes it ("Anthropic"). */
  provider: string;
  /** USD per million input and output tokens; undefined when OpenRouter lists no price. */
  inPerM: number | undefined;
  outPerM: number | undefined;
  /** It can call tools. Mímir cannot work without them. */
  tools: boolean;
  /** It reads images: it can read a photographed document. */
  vision: boolean;
}

/** OpenRouter sends a price per token as a decimal string; per million, or unknown. */
export function perMillion(price: string | null | undefined): number | undefined {
  if (price === undefined || price === null || !/^\d+(\.\d+)?(e-?\d+)?$/.test(price)) return undefined;
  return Number.parseFloat(price) * 1e6;
}

/** "Anthropic: Claude Sonnet 4.5" with id "anthropic/claude-sonnet-4.5" → provider and name. */
export function splitName(id: string, name: string | null | undefined): { provider: string; name: string } {
  const full = name?.trim() ?? "";
  const colon = full.indexOf(": ");
  if (colon > 0) return { provider: full.slice(0, colon), name: full.slice(colon + 2) };
  const slash = id.indexOf("/");
  return { provider: slash > 0 ? id.slice(0, slash) : "", name: full || id };
}

/** Every model OpenRouter lists, as it lists them (Spec: counsel.SET-3). Public endpoint: no key. */
export async function listModels(): Promise<ModelInfo[]> {
  const res = await send(`${BASE}/models`);
  const raw = await res.clone().text().catch(() => "");
  const refused = await refusal(res);
  if (refused) throw refused;
  const parsed = parseJsonAs(ModelListSchema, raw, "models");
  if (!parsed.ok) throw new OpenRouterError(`The model list came in an unexpected shape: ${parsed.problems.slice(0, 3).join("; ")}`, "other");
  return parsed.value.data.map((m) => ({
    id: m.id,
    ...splitName(m.id, m.name),
    inPerM: perMillion(m.pricing?.prompt),
    outPerM: perMillion(m.pricing?.completion),
    tools: m.supported_parameters?.includes("tools") === true,
    vision: m.architecture?.input_modalities?.includes("image") === true,
  }));
}

/** Models whose name or provider holds every word of the search (Spec: counsel.SET-5). */
export function searchModels(models: readonly ModelInfo[], query: string): ModelInfo[] {
  const words = query.toLowerCase().split(/\s+/).filter((w) => w !== "");
  return models.filter((m) => {
    const hay = `${m.provider} ${m.name} ${m.id}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
