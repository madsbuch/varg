/**
 * The document library (.spec/library.json): blood tests, scan reports,
 * letters. Same shape as Tally's: a document is filed the moment it is
 * added (its file kept as a blob) and read in the background by a model
 * that can see it, once (DOC-2). What the model read (a title, the date,
 * a summary, every measurement as printed) is what Mímir works from later.
 *
 * Reading holds the foreground service like an answer does, so switching
 * apps does not kill it. A read cut short by going off screen stays
 * pending and is picked up again when Varg is back on screen; one that
 * failed on screen shows in red with Retry.
 */
// Spec: DOC-1, DOC-2, DOC-3
import { note, noteUnreadable } from "./diagnostics";
import { z } from "zod";
import type { AppData, DocumentValue, LibraryDocument } from "../types";
import { blobDelete, blobGet, blobPut, toBase64 } from "./blobs";
import { askAboutFile, loadMimirSettings, readingModel } from "./openrouter";
import { holdAnswer } from "./answer-service";
import { errorText } from "./http";
import { parseJsonAs } from "./schema";
import { localDate } from "./garmin";
import { parseDecimal } from "./units";

/** A document larger than this is refused when added. Spec: library.max-bytes */
export const MAX_DOC_BYTES = 15 * 1024 * 1024;
const STORE = "documents";

type Update = (fn: (d: AppData) => AppData) => void;

/** What the file picker offers: a photo or a PDF. */
export const DOC_ACCEPT = "image/*,application/pdf";

export function withDocument(data: AppData, doc: LibraryDocument): AppData {
  return { ...data, documents: [...data.documents.filter((d) => d.id !== doc.id), doc] };
}

export function withoutDocument(data: AppData, id: string): AppData {
  return { ...data, documents: data.documents.filter((d) => d.id !== id) };
}

/** The library, newest first by the day each is about (the day it was added when unread). */
export function libraryOrder(docs: readonly LibraryDocument[]): LibraryDocument[] {
  const day = (d: LibraryDocument) => d.documentDate ?? d.createdAt.slice(0, 10);
  return [...docs].sort((a, b) => day(b).localeCompare(day(a)) || b.createdAt.localeCompare(a.createdAt));
}

/* ------------------------------- The reading ------------------------------- */

const SYSTEM = [
  "You read a health document (a blood test, a scan report, a letter) and return it as structured data.",
  "Respond with a SINGLE JSON object and nothing else: no markdown, no code fences.",
  "Schema:",
  '{"title": string (short, what this document is, e.g. "Blood panel · full count"),',
  '"kind": "lab" | "imaging" | "report" | "note" | "other",',
  '"document_date": string | null ("YYYY-MM-DD"),',
  '"summary": string (2-4 sentences: what was measured, and specifically what is outside its reference range),',
  '"values": [{"name": string, "value": string, "unit": string, "reference": string, "flag": "low" | "high" | "normal" | "unknown"}]}',
  "document_date is the date printed on the document: when the sample was taken, or failing that when the report was issued. If none is legible, return null rather than guessing; never the day it was filed.",
  'Transcribe values exactly as printed, including non-numeric ones like "negative" or "<5". Keep the reference range as written. Set flag from the range when one is given, and "unknown" when it is not.',
  "Name each measurement as printed, in the document's language, without the panel it belongs to.",
  "Include every measurement you can read. A document with none (a letter) has an empty values array and is described in the summary.",
  "Transcribe, do not interpret: no diagnosis, no advice.",
].join("\n");

/** The model's answer, read loosely: models add fields and leave some out. */
const AnswerSchema = z.object({
  title: z.string().nullish(),
  kind: z.string().nullish(),
  document_date: z.string().nullish(),
  summary: z.string().nullish(),
  values: z
    .array(z.object({
      name: z.string(),
      value: z.union([z.string(), z.number()]),
      unit: z.string().nullish(),
      reference: z.string().nullish(),
      flag: z.string().nullish(),
    }))
    .nullish(),
});

const KINDS = ["lab", "imaging", "report", "note", "other"] as const;
const FLAGS = ["low", "high", "normal", "unknown"] as const;
const pick = <T extends string>(all: readonly T[], v: string | null | undefined, fallback: T): T =>
  all.find((x) => x === v?.trim().toLowerCase()) ?? fallback;

/** The JSON object in a model's answer, with whatever it wrapped around it dropped. */
function objectIn(text: string): string {
  const a = text.indexOf("{"), b = text.lastIndexOf("}");
  return a >= 0 && b > a ? text.slice(a, b + 1) : text;
}

/** What the model read off the document, in the stored shape; throws with why when it is not one. */
// Spec: DOC-2
export function readAnswer(text: string): Pick<LibraryDocument, "title" | "kind" | "summary" | "values"> & { documentDate: string | undefined } {
  const parsed = parseJsonAs(AnswerSchema, objectIn(text), "document");
  if (!parsed.ok) {
    noteUnreadable("A document's reading", text);
    throw new Error(`The model's reading was not usable: ${parsed.problems.slice(0, 2).join("; ")}`);
  }
  const a = parsed.value;
  const date = a.document_date?.trim();
  const values: DocumentValue[] = (a.values ?? [])
    .map((v) => ({
      name: v.name.trim(),
      value: typeof v.value === "number" ? v.value.toString() : v.value.trim(),
      unit: v.unit?.trim() ?? "",
      reference: v.reference?.trim() ?? "",
      flag: pick(FLAGS, v.flag, "unknown"),
    }))
    .filter((v) => v.name !== "" && v.value !== "");
  const summary = a.summary?.trim();
  return {
    title: (a.title?.trim() ?? "").slice(0, 80) || "Document",
    kind: pick(KINDS, a.kind, "other"),
    documentDate: date !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined,
    ...(summary ? { summary } : {}),
    values,
  };
}

/** The document without its last failure. */
function withoutError(doc: LibraryDocument): LibraryDocument {
  const copy = { ...doc };
  delete copy.error;
  return copy;
}

const inFlight = new Set<string>();

/**
 * Read a document now: its file to the reading model, the answer into its
 * row. A failure off screen leaves it pending (read again on return);
 * one on screen marks it failed, with why.
 */
// Spec: DOC-2, DOC-4
export async function readDocument(doc: LibraryDocument, update: Update): Promise<void> {
  if (inFlight.has(doc.id)) return;
  inFlight.add(doc.id);
  // An object, so the compiler sees the listener can change it.
  const went = { away: false };
  const away = () => { if (document.visibilityState === "hidden") went.away = true; };
  document.addEventListener("visibilitychange", away);
  await holdAnswer(true);
  try {
    const stored = await blobGet(STORE, doc.id);
    if (!stored) throw new Error("The file is missing from the library");
    const settings = loadMimirSettings();
    const model = readingModel(settings);
    const dataUrl = `data:${doc.mediaType};base64,${await toBase64(stored.blob)}`;
    const intro = doc.note !== undefined ? `Read this document. The owner's note: ${doc.note}` : "Read this document.";
    const answer = readAnswer(await askAboutFile(settings, model, `${SYSTEM}\nToday is ${localDate(Date.now())}: the day it was filed, not its date.`, intro, { dataUrl, mediaType: doc.mediaType, filename: doc.filename }));
    update((d) => {
      const now = d.documents.find((x) => x.id === doc.id);
      if (!now) return d; // deleted while it was read
      return withDocument(d, {
        ...withoutError(now),
        ...answer,
        // No legible date: the day it was added, so it files somewhere and can be corrected.
        documentDate: answer.documentDate ?? now.createdAt.slice(0, 10),
        status: "ready",
        model,
      });
    });
  } catch (e) {
    const why = errorText(e);
    note("documents", `Reading ${doc.title} (${doc.filename}) failed${went.away ? " off screen, read again on return" : ""}: ${why}`);
    update((d) => {
      const now = d.documents.find((x) => x.id === doc.id);
      if (!now) return d;
      return withDocument(d, went.away || document.visibilityState === "hidden" ? { ...now, status: "pending" } : { ...now, status: "error", error: why });
    });
  } finally {
    document.removeEventListener("visibilitychange", away);
    void holdAnswer(false);
    inFlight.delete(doc.id);
  }
}

/** Add a photo or a PDF: filed at once, read in the background. Throws with why it cannot be filed. */
// Spec: DOC-1, DOC-3
export async function addDocument(file: File, note: string, id: string, now: string, update: Update): Promise<void> {
  const mediaType = file.type === "" && /\.pdf$/i.test(file.name) ? "application/pdf" : file.type;
  if (mediaType !== "application/pdf" && !mediaType.startsWith("image/")) throw new Error("Only photos and PDFs");
  if (file.size > MAX_DOC_BYTES) throw new Error(`${(file.size / 1048576).toFixed(1)} MB · at most ${MAX_DOC_BYTES / 1048576} MB`);
  await blobPut(STORE, { key: id, title: file.name, mime: mediaType, createdAt: now, blob: file });
  const n = note.trim();
  const doc: LibraryDocument = {
    id,
    createdAt: now,
    title: n !== "" ? n.slice(0, 80) : "Untitled document",
    kind: "other",
    ...(n !== "" ? { note: n } : {}),
    filename: file.name || "document",
    mediaType,
    values: [],
    status: "pending",
  };
  update((d) => withDocument(d, doc));
  void readDocument(doc, update);
}

/** Read a failed document again. */
export function retryDocument(doc: LibraryDocument, update: Update): void {
  const pending: LibraryDocument = { ...withoutError(doc), status: "pending" };
  update((d) => withDocument(d, pending));
  void readDocument(pending, update);
}

/** Take a document out of the library, its file with it. */
export async function removeDocument(id: string, update: Update): Promise<void> {
  update((d) => withoutDocument(d, id));
  await blobDelete(STORE, id);
}

/** The document's file, for viewing. */
export async function documentFile(id: string): Promise<Blob | undefined> {
  return (await blobGet(STORE, id))?.blob;
}

/** Pick up reads cut short (by a relaunch or going off screen), while Varg is on screen. */
// Spec: DOC-4
export function resumeDocuments(docs: readonly LibraryDocument[], update: Update): void {
  if (document.visibilityState !== "visible") return;
  for (const d of docs) if (d.status === "pending" && !inFlight.has(d.id)) void readDocument(d, update);
}

/* --------------------------------- Markers --------------------------------- */

export interface Marker {
  /** As the newest document names it. */
  name: string;
  unit: string;
  reference: string;
  flag: DocumentValue["flag"];
  /** [day, value] for every reading that is a plain number, oldest first. */
  points: [string, number][];
  /** The newest reading as printed (it may be "<5"). */
  latest: string;
  latestDay: string;
}

/** A value as a number when it is a plain one ("5,4" → 5.4); "<5" and "negative" are not. */
export const valueNumber = (v: string): number | undefined => parseDecimal(v);

/**
 * Every measured marker across the library, over time (FRM-9): one series
 * per name and unit (a marker in other units is another series).
 */
// Spec: DOC-6
export function markers(docs: readonly LibraryDocument[]): Marker[] {
  const out = new Map<string, Marker>();
  const ready = docs.filter((d) => d.status === "ready").sort((a, b) => (a.documentDate ?? "").localeCompare(b.documentDate ?? ""));
  for (const d of ready) {
    const day = d.documentDate ?? d.createdAt.slice(0, 10);
    for (const v of d.values) {
      const key = `${v.name.trim().toLowerCase()}|${v.unit.trim().toLowerCase()}`;
      const m = out.get(key) ?? { name: v.name, unit: v.unit, reference: v.reference, flag: v.flag, points: [], latest: v.value, latestDay: day };
      const n = valueNumber(v.value);
      if (n !== undefined) m.points.push([day, n]);
      if (day >= m.latestDay) Object.assign(m, { name: v.name, reference: v.reference, flag: v.flag, latest: v.value, latestDay: day });
      out.set(key, m);
    }
  }
  return [...out.values()];
}
