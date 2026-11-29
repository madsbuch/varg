/**
 * Diagnostics (.spec/diagnostics.json, adapted from madsbuch/learn-polish):
 * what the app noted about itself, for the owner to read in Skipan →
 * Diagnostics and paste into a message when something seems wrong. Syncs
 * and reads that failed, model replies that could not be read, startup
 * time, uncaught errors. In the app the log is a file beside the database,
 * written by Rust (diagnostics.rs), so it outlives a crash and does not
 * need the database; in a plain browser it is kept in memory.
 *
 * Noting never fails and never throws: a log that cannot be written is
 * left alone, it must never cause errors of its own.
 */
// Spec: DIA-2
import { invoke } from "@tauri-apps/api/core";
import { z } from "zod";
import { inTauri } from "./kv";
import { errorText } from "./http";
import { parseAs } from "./schema";

export const DiagnosticEntrySchema = z.strictObject({ at: z.number(), kind: z.string(), message: z.string() });
export type DiagnosticEntry = z.infer<typeof DiagnosticEntrySchema>;

/** The longest note, in characters (the Rust side cuts there too). */
const MESSAGE = 2400;
/** How much of a model's reply is kept with a note about it. */
const EXCERPT = 600;

const recent = new Map<string, number>();
const memory: DiagnosticEntry[] = [];

/**
 * Note something. The same note twice within a few seconds is noted once.
 */
export function note(kind: string, message: string): void {
  const now = Date.now();
  const key = `${kind}|${message}`;
  const last = recent.get(key);
  if (last !== undefined && now - last < 5000) return;
  recent.set(key, now);
  if (recent.size > 200) recent.clear();
  const text = message.slice(0, MESSAGE);
  console.warn(`${kind}: ${text}`);
  if (inTauri()) {
    invoke("diagnostics_note", { kind, message: text }).catch(() => undefined);
  } else {
    memory.unshift({ at: Math.floor(now / 1000), kind, message: text });
    memory.splice(300);
  }
}

/** Note a thrown value, whatever it is. */
export function noteError(kind: string, what: string, e: unknown): void {
  note(kind, `${what}: ${errorText(e)}`);
}

/** A model reply that could not be read, with the start of it. */
export function noteUnreadable(what: string, reply: string): void {
  const more = reply.length > EXCERPT ? " …" : "";
  note("model reply", `${what} could not be read. The reply began: ${reply.slice(0, EXCERPT)}${more}`);
}

/** The log, newest first. */
// Spec: DIA-3
export async function diagnostics(): Promise<DiagnosticEntry[]> {
  if (!inTauri()) return [...memory];
  const raw: unknown = await invoke("diagnostics_list");
  const list = parseAs(z.array(DiagnosticEntrySchema), raw, "diagnostics");
  if (!list.ok) throw new Error(list.problems.join("; "));
  return list.value;
}

export async function clearDiagnostics(): Promise<void> {
  if (!inTauri()) { memory.length = 0; return; }
  await invoke("diagnostics_clear");
}

/** The log as text, to paste into a message: the build first, then one line per note. */
export function diagnosticsText(build: string, entries: readonly DiagnosticEntry[]): string {
  return [build, ...entries.map((e) => `${new Date(e.at * 1000).toISOString()} [${e.kind}] ${e.message}`)].join("\n");
}

/** Notes what nothing else caught: uncaught exceptions and rejected promises. */
// Spec: DIA-2
export function noteUncaught(): void {
  window.addEventListener("error", (event) => {
    const where = event.filename ? ` (${event.filename}:${event.lineno})` : "";
    note("uncaught", `${event.error instanceof Error ? errorText(event.error) : event.message}${where}`);
  });
  window.addEventListener("unhandledrejection", (event) => {
    note("uncaught", errorText(event.reason));
  });
}
