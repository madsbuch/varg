/**
 * The animation check, off the UI thread: the app's side of motion-worker.ts.
 * One worker for the app's life. A worker that cannot load or crashes fails
 * every request loudly (the model is told, nothing is saved), and the next
 * request starts a fresh one.
 */
// Spec: MIM-8
import type { MotionData } from "../types";
import type { MotionReply, MotionRequest } from "./motion-worker";

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (problems: string[]) => void; reject: (e: Error) => void }>();

function getWorker(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL("./motion-worker.ts", import.meta.url), { type: "module" });
  w.onmessage = (e: MessageEvent<MotionReply>) => {
    const r = e.data;
    const p = pending.get(r.id);
    if (!p) return;
    pending.delete(r.id);
    if ("error" in r) p.reject(new Error(`animation check: ${r.error}`));
    else p.resolve(r.problems);
  };
  w.onerror = (e) => {
    const err = new Error(`animation check: ${e.message || "worker failed to load"}`);
    for (const p of pending.values()) p.reject(err);
    pending.clear();
    w.terminate();
    worker = null;
  };
  worker = w;
  return w;
}

/** What is wrong with an animation (motionProblems), computed in the worker. */
export function checkMotion(motion: MotionData): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    const msg: MotionRequest = { id, motion };
    getWorker().postMessage(msg);
  });
}
