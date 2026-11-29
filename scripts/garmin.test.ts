import { describe, expect, test } from "bun:test";
import { matchSessions, overlapSeconds, parseActivity, type GarminActivity } from "../src/lib/garmin";
import type { Session } from "../src/types";
import { must } from "./must";

const T0 = Date.parse("2026-11-10T17:00:00Z");
const min = (m: number) => m * 60_000;

function session(id: string, startMin: number, endMin: number): Session {
  return { id, name: id, date: new Date(T0 + min(startMin)).toISOString(), finishedAt: new Date(T0 + min(endMin)).toISOString(), entries: [] };
}
function watch(id: number, startMin: number, lengthMin: number): GarminActivity {
  return { id, name: `w${id}`, type: "strength_training", start: T0 + min(startMin), seconds: lengthMin * 60 };
}

describe("parseActivity", () => {
  test("takes the GMT start, elapsed time and zones from a search row", () => {
    const a = parseActivity({
      activityId: 42, activityName: "Morning Ride", activityType: { typeKey: "indoor_cycling" },
      startTimeGMT: "2026-08-31 22:01:18", elapsedDuration: 2404.9, duration: 2300,
      averageHR: 141, maxHR: 172, avgPower: 201, hrTimeInZone_2: 600, hrTimeInZone_3: 900,
    });
    expect(a?.start).toBe(Date.parse("2026-08-31T22:01:18Z"));
    expect(a?.seconds).toBe(2404.9);
    expect(a?.type).toBe("indoor_cycling");
    expect(a?.hrZones).toEqual([0, 600, 900, 0, 0]);
  });

  test("prefers beginTimestamp and drops rows without a window", () => {
    expect(parseActivity({ activityId: 1, beginTimestamp: 1788213678000, startTimeGMT: "2000-01-01 00:00:00", duration: 10 })?.start).toBe(1788213678000);
    expect(parseActivity({ activityId: 1, duration: 10 })).toBeUndefined();
  });
});

describe("matchSessions", () => {
  test("matches on shared time, not on start time", () => {
    // Watch started 4 minutes before Varg and stopped 6 minutes after.
    const m = matchSessions([session("s", 0, 30)], [watch(1, -4, 40)]);
    expect(m.get("s")?.id).toBe(1);
  });

  test("a watch started late still matches", () => {
    expect(matchSessions([session("s", 0, 45)], [watch(1, 10, 50)]).get("s")?.id).toBe(1);
  });

  test("a brush of under a minute is not a match", () => {
    expect(overlapSeconds([0, min(30)], [min(29.5), min(60)])).toBe(30);
    expect(matchSessions([session("s", 0, 30)], [watch(1, 29.5, 30)]).size).toBe(0);
  });

  test("takes the activity it shares the most time with", () => {
    const m = matchSessions([session("s", 0, 60)], [watch(1, -20, 25), watch(2, 10, 60)]);
    expect(m.get("s")?.id).toBe(2);
  });

  test("one activity goes to one session, the bigger overlap first", () => {
    const m = matchSessions([session("a", 0, 10), session("b", 12, 60)], [watch(1, 0, 60)]);
    expect(m.get("b")?.id).toBe(1);
    expect(m.has("a")).toBe(false);
  });

  test("an unfinished session never matches", () => {
    const open: Session = { id: "o", name: "o", date: new Date(T0).toISOString(), entries: [] };
    expect(matchSessions([open], [watch(1, 0, 30)]).size).toBe(0);
  });
});

describe("Garmin's rate limit", () => {
  test("Retry-After in seconds or as a date; without one, 5 s, 20 s, then a pause", async () => {
    const { retryAfterMs } = await import("../src/lib/garmin");
    const now = Date.parse("2026-11-29T16:00:00Z");
    expect(retryAfterMs("30", now, 0)).toBe(30_000);
    expect(retryAfterMs("Sun, 29 Nov 2026 16:10:00 GMT", now, 0)).toBe(600_000);
    expect(retryAfterMs(null, now, 0)).toBe(5_000);
    expect(retryAfterMs(null, now, 1)).toBe(20_000);
    expect(retryAfterMs("", now, 2)).toBe(15 * 60_000);
  });

  test("an activity refused for the limit is due again at once", async () => {
    const { detailsDue } = await import("../src/lib/garmin");
    const now = Date.parse("2026-11-29T16:00:00Z");
    const a: GarminActivity = { id: 7, name: "Indoor Cycling", type: "indoor_cycling", start: now - 864e5, seconds: 2700 };
    expect(detailsDue([a], [{ id: 7, at: new Date(now - 60_000).toISOString(), problem: "Indoor Cycling: Garmin activity-service: HTTP 429" }], now)).toHaveLength(1);
    expect(detailsDue([a], [{ id: 7, at: new Date(now - 60_000).toISOString(), problem: "Indoor Cycling: Garmin activity-service: HTTP 500" }], now)).toHaveLength(0);
  });
});

describe("the request queue", () => {
  test("one at a time, spaced; a short 429 is waited out; a long one pauses every request after it", async () => {
    const { request, RateLimited } = await import("../src/lib/garmin");
    const calls: number[] = [];
    const answers = [
      new Response("", { status: 429, headers: { "Retry-After": "0" } }),
      new Response("ok", { status: 200 }),
      new Response("ok", { status: 200 }),
      new Response("", { status: 429, headers: { "Retry-After": "3600" } }),
    ];
    const realFetch = globalThis.fetch;
    if (!("window" in globalThis)) Reflect.set(globalThis, "window", {});
    Reflect.set(globalThis, "fetch", () => { calls.push(Date.now()); return Promise.resolve(must(answers.shift())); });
    try {
      const [a, b] = await Promise.all([request("https://x/a", {}), request("https://x/b", {})]);
      expect(a.status).toBe(200);
      expect(b.status).toBe(200);
      expect(calls).toHaveLength(3);
      expect(must(calls[2]) - must(calls[1])).toBeGreaterThanOrEqual(390);
      const outcome = (p: Promise<unknown>) => p.then(() => "answered", (e: unknown) => (e instanceof RateLimited ? "limited" : "failed"));
      expect(await outcome(request("https://x/c", {}))).toBe("limited");
      expect(await outcome(request("https://x/d", {}))).toBe("limited");
      expect(calls).toHaveLength(4); // paused: d never reached Garmin
    } finally {
      Reflect.set(globalThis, "fetch", realFetch);
    }
  });
});
