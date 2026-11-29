/**
 * Reading a watch activity's FIT file, on its own thread (Spec: FRM-3):
 * unzip, decode every record, resample to seconds and measure. A long ride
 * is tens of thousands of records; on the UI thread a sync that reads a
 * dozen of them would stutter the app, so they are read here, in order.
 */
import { metricsFromDownload, type StreamMetrics } from "./fit";
import { parseAs } from "./schema";
import { errorText } from "./http";
import { z } from "zod";

export interface FitRequest {
  id: number;
  bytes: Uint8Array;
}
export type FitReply = { id: number; metrics: StreamMetrics | null } | { id: number; error: string };

const RequestSchema = z.object({ id: z.int(), bytes: z.instanceof(Uint8Array) });

self.onmessage = (e: MessageEvent<unknown>) => {
  const req = parseAs(RequestSchema, e.data, "request");
  if (!req.ok) return;
  const { id, bytes } = req.value;
  metricsFromDownload(bytes).then(
    (metrics) => { self.postMessage({ id, metrics: metrics ?? null } satisfies FitReply); },
    (err: unknown) => { self.postMessage({ id, error: errorText(err) } satisfies FitReply); },
  );
};
