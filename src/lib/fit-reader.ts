/**
 * The app's side of fit-worker.ts: one worker for the app's life. A worker
 * that cannot load or crashes fails every request loudly (the activity's
 * reading is marked failed, with why), and the next request starts afresh.
 */
// Spec: FRM-3
import type { StreamMetrics } from "./fit";
import type { FitReply, FitRequest } from "./fit-worker";

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (m: StreamMetrics | undefined) => void; reject: (e: Error) => void }>();

function getWorker(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL("./fit-worker.ts", import.meta.url), { type: "module" });
  w.onmessage = (e: MessageEvent<FitReply>) => {
    const r = e.data;
    const p = pending.get(r.id);
    if (!p) return;
    pending.delete(r.id);
    if ("error" in r) p.reject(new Error(`FIT: ${r.error}`));
    else p.resolve(r.metrics ?? undefined);
  };
  w.onerror = (e) => {
    const err = new Error(`FIT: ${e.message || "worker failed to load"}`);
    for (const p of pending.values()) p.reject(err);
    pending.clear();
    w.terminate();
    worker = null;
  };
  worker = w;
  return w;
}

/** The metrics of a downloaded activity file, measured in the worker. */
export function readFitMetrics(bytes: Uint8Array): Promise<StreamMetrics | undefined> {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    const msg: FitRequest = { id, bytes };
    getWorker().postMessage(msg, [bytes.buffer]);
  });
}
