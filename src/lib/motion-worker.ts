/**
 * The animation check's own thread (Spec: MIM-8). motionProblems samples an
 * animation Mímir authored a thousand times a second of its loop: 60–170 ms
 * on a desktop, several times that on a phone. On the UI thread that froze
 * the app every time Mímir created or fixed an exercise; here it runs beside
 * it, like the beat model (beat-worker.ts). Requests are answered in order.
 */
import { motionProblems } from "./motion-check";
import { MotionSchema, parseAs } from "./schema";
import { errorText } from "./http";
import { z } from "zod";

export interface MotionRequest {
  id: number;
  motion: unknown;
}
export type MotionReply = { id: number; problems: string[] } | { id: number; error: string };

const RequestSchema = z.object({ id: z.int(), motion: z.unknown() });

self.onmessage = (e: MessageEvent<unknown>) => {
  const req = parseAs(RequestSchema, e.data, "request");
  if (!req.ok) return;
  const { id } = req.value;
  let reply: MotionReply;
  try {
    const motion = parseAs(MotionSchema, req.value.motion, "motion");
    reply = motion.ok ? { id, problems: motionProblems(motion.value) } : { id, problems: motion.problems };
  } catch (err) {
    reply = { id, error: errorText(err) };
  }
  self.postMessage(reply);
};
