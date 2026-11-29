/**
 * Garmin Connect, through the Personal API: read-only, personal use, no
 * server. The owner creates a key in Garmin Connect (Settings → Personal
 * API Key); Varg trades it for a 24-hour bearer token and pulls:
 *
 * - FTP, from the newest ride that carries one (it is not in the profile),
 * - the watch's activities, for the Saga and for heart rate on Varg
 *   sessions (matched by overlapping time, never by start time: the watch
 *   and Varg are started independently),
 * - last night's readiness for the Den: sleep, HRV, Body Battery, resting HR,
 * - a year of days (garmin-days.ts): resting HR, HRV with its baseline,
 *   sleep and its stages, stress, Body Battery, respiration, SpO2,
 *   intensity minutes, VO2max, weight; the heart-rate zones (which Varg
 *   follows, like FTP) and Fitness Age,
 * - per recent activity, its detail (recovery heart rate, RPE) and its
 *   FIT file, measured in a worker for decoupling and efficiency (fit.ts).
 *
 * form.ts turns all of it into the performance metrics Mímir and the
 * Saga's Form read (.spec/form.json).
 *
 * Everything fetched is cached on the device, so the Den and the Saga
 * render offline. It is derived data and can always be fetched again,
 * which is why it lives in the settings store (kv.ts), not the training data.
 *
 * Failures are kept and shown (Skipan in red, the Den card), never
 * swallowed: a sync that quietly stopped looks exactly like a quiet week.
 *
 * Spec: https://developer.garmin.com/gc-developer-program/personal/swagger-docs/
 */
import { note, noteError } from "./diagnostics";
import { useSyncExternalStore } from "react";
import { errorText, httpFetch } from "./http";
import { loadFtp, saveFtp } from "./ride";
import type { Session } from "../types";
import { kvGet, kvRead, kvRemove, kvSet } from "./kv";
import { z } from "zod";
import { parseAs, parseJsonAs } from "./schema";
import {
  FitnessAgeSchema, GarminDaySchema, GarminDetailSchema, GarminZonesSchema, RawActivityDetail, RawDailiesV2, RawHrvRange,
  RawWeightRange, defaultZones, isDetailStale, kg, mergeDays, readDailies, readDetail, readFitnessAge, readHrvRange, readSleeps,
  readVo2, readWeights, readZones, spans, type DayPatch, type GarminDetail,
} from "./garmin-days";
import { readFitMetrics } from "./fit-reader";
import { MIN_ANALYSED_S, WARMUP_S } from "./fit";
import { hrZonesProblem, loadHrZones, saveHrZones } from "./hr";

const BASE = "https://personal.connectapi.garmin.com";
const TOKEN_PATH = "/personalapitoken-service/personal-api/personal-api-key/token";

const KEY_KEY = "varg.garmin.key";
const TOKEN_KEY = "varg.garmin.token";
/**
 * The small state (sync times, readiness, FTP, zones, switches). The history
 * lives under keys of its own, written only when it changes, so a sync's
 * "syncing" flag never rewrites years of days (Spec: FRM-8).
 */
const STATE_KEY = "varg.garmin.state.v3";
const ACTIVITIES_KEY = "varg.garmin.activities.v1";
const DAYS_KEY = "varg.garmin.days.v1";
const DETAILS_KEY = "varg.garmin.details.v1";
/** v2 held everything in one value: split on first read. */
const V2_STATE_KEY = "varg.garmin.state.v2";
/** v1 had no days, zones or details: dropped and fetched again in full. */
const OLD_STATE_KEY = "varg.garmin.state.v1";

/** Re-sync on open or return at most this often; Sync now ignores it. */
const SYNC_EVERY_MS = 15 * 60 * 1000;
/** First sync reaches this far back; later ones overlap the last by a few days. */
const RESYNC_OVERLAP_DAYS = 3;
const PAGE = 99;
/** Recent syncs page at most this far; the one full pull of every activity, further. */
const MAX_PAGES = 20;
const MAX_HISTORY_PAGES = 100;
/** The day record is backfilled a year per sync until Garmin has nothing older, or this far back. */
/** Spec: form.history-years */
export const MAX_HISTORY_YEARS = 10;
/** The days are fetched again this far back on every sync: last night's numbers settle late. */
const DAYS_OVERLAP = 7;
/** Garmin's range endpoints answer at most about a month at a time. */
const SPAN_DAYS = 28;
/** Details read per sync, newest first; older ones follow on the next syncs until all are read. */
const DETAILS_PER_SYNC = 40;

// --- What Varg keeps ---------------------------------------------------------

/** One watch activity, trimmed to what Varg shows. Times in ms UTC, durations in s. */
const GarminActivitySchema = z.strictObject({
  id: z.int(),
  name: z.string(),
  /** Garmin's type key: "running", "indoor_cycling", "strength_training"… */
  type: z.string(),
  start: z.number(),
  /** Elapsed, pauses included: the window the watch was running. */
  seconds: z.number(),
  meters: z.number().optional(),
  kcal: z.number().optional(),
  avgHr: z.number().optional(),
  maxHr: z.number().optional(),
  avgPower: z.number().optional(),
  normPower: z.number().optional(),
  /** Seconds in heart-rate zones 1-5. */
  hrZones: z.array(z.number()).optional(),
  /** Garmin's training effect, 0-5, and its label ("TEMPO", "VO2MAX"…). */
  aerobicTe: z.number().optional(),
  anaerobicTe: z.number().optional(),
  teLabel: z.string().optional(),
  /** Garmin's training load (EPOC) for the activity. */
  load: z.number().optional(),
  tss: z.number().optional(),
  intensityFactor: z.number().optional(),
  /** VO2max and lactate-threshold heart rate as measured in it. */
  vo2max: z.number().optional(),
  ltHr: z.number().optional(),
  /** Best average power over [seconds, watts]: the activity's power curve. */
  bestPower: z.array(z.tuple([z.number(), z.number()])).optional(),
  /** rpm on the bike, steps per minute running. */
  avgCadence: z.number().optional(),
  /** m/s */
  avgSpeed: z.number().optional(),
  elevationGain: z.number().optional(),
  avgRespiration: z.number().optional(),
  /** Body Battery spent (negative) during it. */
  bodyBattery: z.number().optional(),
  moderateMinutes: z.number().optional(),
  vigorousMinutes: z.number().optional(),
  /** Strength: what the watch counted. */
  reps: z.number().optional(),
  sets: z.number().optional(),
  exerciseSets: z.array(z.strictObject({
    category: z.string(),
    reps: z.number().optional(),
    sets: z.number().optional(),
    /** kg */
    maxWeight: z.number().optional(),
  })).optional(),
});
export type GarminActivity = z.infer<typeof GarminActivitySchema>;

const GarminFtpSchema = z.strictObject({
  watts: z.number(),
  activityId: z.int(),
  activityName: z.string(),
  /** When that ride started, ms UTC. */
  rideStart: z.number(),
});
export type GarminFtp = z.infer<typeof GarminFtpSchema>;

const GarminReadinessSchema = z.strictObject({
  /** The local calendar date it describes, yyyy-MM-dd. */
  date: z.string(),
  sleepSeconds: z.number().optional(),
  sleepScore: z.number().optional(),
  hrvLastNight: z.number().optional(),
  hrvWeekly: z.number().optional(),
  /** BALANCED, UNBALANCED, LOW, POOR… */
  hrvStatus: z.string().optional(),
  bodyBatteryAtWake: z.number().optional(),
  bodyBatteryNow: z.number().optional(),
  restingHr: z.number().optional(),
  /** Parts that failed, with why. The rest still shows. */
  errors: z.array(z.string()),
});
export type GarminReadiness = z.infer<typeof GarminReadinessSchema>;

/** The cache as stored (`syncing` is written but describes one run only). */
const GarminStateSchema = z.strictObject({
  activities: z.array(GarminActivitySchema),
  ftp: GarminFtpSchema.optional(),
  /** Why the last FTP lookup did not produce one. */
  ftpError: z.string().optional(),
  readiness: GarminReadinessSchema.optional(),
  /** Last sync that completed, ISO. */
  lastSync: z.string().optional(),
  /** Last attempt, ISO, successful or not. */
  lastAttempt: z.string().optional(),
  /** Set when the last sync failed outright; cleared by the next success. */
  error: z.string().optional(),
  /** Activities Garmin sent that did not read, each with why: shown in red. */
  problems: z.array(z.string()).optional(),
  /** Take FTP from Garmin. On by default; off keeps the FTP typed in Skipan. */
  followFtp: z.boolean(),
  /** The day-by-day record, oldest first (garmin-days.ts). */
  days: z.array(GarminDaySchema),
  /** Parts of the days' sync that failed, each with why: shown in red. */
  dayErrors: z.array(z.string()).optional(),
  zones: z.array(GarminZonesSchema).optional(),
  /** Take the heart-rate zones from Garmin. On by default; off keeps the zones typed in Skipan. */
  followZones: z.boolean(),
  fitnessAge: FitnessAgeSchema.optional(),
  /** Per activity, what its detail and file add. */
  details: z.array(GarminDetailSchema),
  /** Every activity Garmin has was pulled once; later syncs fetch the recent days only. */
  activitiesComplete: z.boolean().optional(),
  /** The oldest day asked for so far, and whether Garmin has nothing before it. */
  daysFrom: z.string().optional(),
  daysComplete: z.boolean().optional(),
  /** The last day the recent days were fetched in full up to; a sync with a failed part leaves it, so the gap is fetched again. */
  daysSyncedTo: z.string().optional(),
  /** Garmin answered 429: no request before this, ISO. Persisted, so a relaunch does not hammer it either. */
  pausedUntil: z.string().optional(),
  syncing: z.boolean(),
});
export type GarminState = z.infer<typeof GarminStateSchema>;

const EMPTY: GarminState = { activities: [], followFtp: true, days: [], followZones: true, details: [], syncing: false };

const SmallStateSchema = GarminStateSchema.omit({ activities: true, days: true, details: true });
const HISTORY = { activities: ACTIVITIES_KEY, days: DAYS_KEY, details: DETAILS_KEY } as const;

function writeHistory(patch: Partial<GarminState>): void {
  try {
    if (patch.activities) kvSet(ACTIVITIES_KEY, JSON.stringify(patch.activities));
    if (patch.days) kvSet(DAYS_KEY, JSON.stringify(patch.days));
    if (patch.details) kvSet(DETAILS_KEY, JSON.stringify(patch.details));
  } catch {
    // Storage full or blocked: the state still holds for this run.
  }
}

/** The cache as stored. Unreadable, a part is fetched again (and named in red). */
function readState(): GarminState {
  const small = kvRead(STATE_KEY, SmallStateSchema);
  if (small) {
    return {
      ...small,
      activities: kvRead(HISTORY.activities, z.array(GarminActivitySchema)) ?? [],
      days: kvRead(HISTORY.days, z.array(GarminDaySchema)) ?? [],
      details: kvRead(HISTORY.details, z.array(GarminDetailSchema)) ?? [],
      syncing: false,
    };
  }
  const v2 = kvRead(V2_STATE_KEY, GarminStateSchema);
  if (v2) {
    const { activities, days, details, ...rest } = v2;
    writeHistory({ activities, days, details });
    try {
      kvSet(STATE_KEY, JSON.stringify({ ...rest, syncing: false }));
      kvRemove(V2_STATE_KEY);
    } catch { /* ignore */ }
    return { ...v2, syncing: false };
  }
  // The v1 cache had no days, zones or details: start over and fetch a year.
  const old = kvRead(OLD_STATE_KEY, z.object({ followFtp: z.boolean() }));
  try { kvRemove(OLD_STATE_KEY); } catch { /* ignore */ }
  return old ? { ...EMPTY, followFtp: old.followFtp } : EMPTY;
}

let state: GarminState = readState();
const listeners = new Set<() => void>();

function setState(patch: Partial<GarminState>): void {
  state = { ...state, ...patch };
  writeHistory(patch);
  try {
    // `syncing` describes this run only; readState resets it anyway.
    const small = Object.fromEntries(Object.entries(state).filter(([k]) => !(k in HISTORY)));
    kvSet(STATE_KEY, JSON.stringify({ ...small, syncing: false }));
  } catch {
    // Storage full or blocked: the state still holds for this run.
  }
  for (const l of listeners) l();
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

export function useGarmin(): GarminState {
  return useSyncExternalStore(subscribe, () => state);
}

/** The cached Garmin state, outside React (Mímir reads it). */
export function garminSnapshot(): GarminState {
  return state;
}

export function setFollowFtp(on: boolean): void {
  setState({ followFtp: on });
  if (on && state.ftp) saveFtp(state.ftp.watts);
}

/** Follow Garmin's heart-rate zones (its default set), or keep the ones typed in Skipan. */
export function setFollowZones(on: boolean): void {
  setState({ followZones: on });
  if (on) applyZones();
}

/** Garmin's default zones into Varg's, when followed and readable. */
function applyZones(): void {
  const z = state.zones ? defaultZones(state.zones) : undefined;
  if (!state.followZones || !z) return;
  const zones = { floors: z.floors, max: z.max };
  if (hrZonesProblem(zones) !== null) return;
  const now = loadHrZones();
  if (now?.max === zones.max && now.floors.every((f, i) => f === zones.floors[i])) return;
  saveHrZones(zones);
}

// --- The key -------------------------------------------------------------------

export function loadGarminKey(): string {
  try {
    return kvGet(KEY_KEY) ?? "";
  } catch {
    return "";
  }
}

/** Saving a new key drops the token minted from the old one. Empty disconnects. */
export function saveGarminKey(key: string): void {
  const k = key.trim();
  try {
    if (k) kvSet(KEY_KEY, k);
    else kvRemove(KEY_KEY);
    kvRemove(TOKEN_KEY);
  } catch {
    // ignore
  }
  if (!k) setState({ ...EMPTY, followFtp: state.followFtp, followZones: state.followZones });
}

// --- Auth ---------------------------------------------------------------------

const CachedTokenSchema = z.strictObject({ token: z.string().min(1), exp: z.number(), key: z.string() });
type CachedToken = z.infer<typeof CachedTokenSchema>;

/** The JWT's exp claim, in ms. No signature check: Garmin checks it. */
function jwtExpiry(token: string): number {
  const part = token.split(".")[1];
  if (!part) throw new Error("Garmin returned a token Varg cannot read");
  const json = atob(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "="));
  const claims = parseJsonAs(z.object({ exp: z.number() }), json, "token");
  if (!claims.ok) throw new Error(`Garmin's token carries no expiry (${claims.problems.join("; ")})`);
  return claims.value.exp * 1000;
}

async function bearer(key: string): Promise<string> {
  const cached = kvRead(TOKEN_KEY, CachedTokenSchema);
  // Same margin as Garmin's own client: renew with an hour to spare.
  if (cached?.key === key && cached.exp - Date.now() > 60 * 60 * 1000) return cached.token;
  const res = await httpFetch(BASE + TOKEN_PATH, {
    method: "POST",
    headers: { Accept: "*/*", Authorization: `ApiKey ${key}` },
  });
  if (res.status === 401 || res.status === 403) {
    throw new Error("Garmin refused the API key. It may have expired or been deleted: create a new one in Garmin Connect.");
  }
  if (!res.ok) throw new Error(`Garmin token request failed: HTTP ${res.status}`);
  const token = (await res.text()).trim();
  const exp = jwtExpiry(token);
  try {
    kvSet(TOKEN_KEY, JSON.stringify({ token, exp, key } satisfies CachedToken));
  } catch {
    // ignore
  }
  return token;
}

/**
 * GET a Garmin path and read the answer as `schema`. Resolves undefined on
 * 204/404 (no data for that day); throws with every problem when the answer
 * is not what the schema says, so the part fails in red.
 */
/** Garmin answered 429 and asked for a longer wait than a sync can hold: nothing more until `until`. */
export class RateLimited extends Error {
  constructor(readonly until: number) {
    super(`Garmin limit · next try ${new Date(until).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`);
  }
}

/** Requests go one at a time, at least this far apart: Garmin limits a personal key. */
const MIN_GAP_MS = 400;
/** A 429 asking for at most this long is waited out in place (twice at most)… */
const SHORT_WAIT_MS = 60_000;
/** …a longer one, or a third, pauses the sync at least this long. */
const PAUSE_MS = 15 * 60_000;

/**
 * How long a 429 asks to wait: Retry-After in seconds or as a date, else
 * 5 s, then 20 s, then a pause. Pure, for the tests.
 */
export function retryAfterMs(header: string | null, now: number, attempt: number): number {
  if (header !== null && header.trim() !== "") {
    const secs = parseWholeSeconds(header.trim());
    if (secs !== undefined) return secs * 1000;
    const at = Date.parse(header);
    if (Number.isFinite(at)) return Math.max(0, at - now);
  }
  return attempt === 0 ? 5_000 : attempt === 1 ? 20_000 : PAUSE_MS;
}
const parseWholeSeconds = (s: string): number | undefined => (/^\d+$/.test(s) ? Number.parseInt(s, 10) : undefined);

let queue: Promise<unknown> = Promise.resolve();
let lastRequestAt = 0;
let pausedUntil = 0;
const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/**
 * Every Garmin request goes through here: one at a time, MIN_GAP_MS apart,
 * none while Garmin has asked to wait (Spec: FRM-11). A first sync is a few
 * hundred requests; fired in parallel, Garmin refused them with 429.
 */
// Spec: FRM-11
export function request(url: string, init: RequestInit): Promise<Response> {
  const run = async (): Promise<Response> => {
    for (let attempt = 0; ; attempt++) {
      if (Date.now() < pausedUntil) throw new RateLimited(pausedUntil);
      const gap = lastRequestAt + MIN_GAP_MS - Date.now();
      if (gap > 0) await sleep(gap);
      lastRequestAt = Date.now();
      const res = await httpFetch(url, init);
      if (res.status !== 429) return res;
      const wait = retryAfterMs(res.headers.get("Retry-After"), Date.now(), attempt);
      if (wait <= SHORT_WAIT_MS && attempt < 2) { await sleep(wait); continue; }
      pausedUntil = Date.now() + Math.max(wait, PAUSE_MS);
      throw new RateLimited(pausedUntil);
    }
  };
  const p = queue.then(run, run);
  queue = p.catch(() => undefined);
  return p;
}

async function get<S extends z.ZodType>(token: string, path: string, schema: S, params: Record<string, string | number> = {}): Promise<z.infer<S> | undefined> {
  const q = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, typeof v === "number" ? v.toString() : v]));
  const qs = q.toString();
  const url = `${BASE}${path}${qs ? `?${qs}` : ""}`;
  const res = await request(url, { headers: { Accept: "application/json", Authorization: `Bearer ${token}` } });
  if (res.status === 204 || res.status === 404) return undefined;
  if (res.status === 401) {
    try { kvRemove(TOKEN_KEY); } catch { /* ignore */ }
    throw new Error("Garmin rejected the token. Sync again; if it persists, renew the API key.");
  }
  if (!res.ok) throw new Error(`Garmin ${path.split("/")[1] ?? path}: HTTP ${res.status}`);
  const text = await res.text();
  if (text === "") return undefined;
  const what = path.split("/")[1] ?? path;
  const parsed = parseJsonAs(schema, text, what);
  if (!parsed.ok) throw new Error(`Garmin ${what}: ${parsed.problems.slice(0, 3).join("; ")}`);
  return parsed.value;
}

/** GET a Garmin path as bytes (the activity file). */
async function getBytes(token: string, path: string): Promise<Uint8Array> {
  const res = await request(`${BASE}${path}`, { headers: { Accept: "*/*", Authorization: `Bearer ${token}` } });
  if (res.status === 401) {
    try { kvRemove(TOKEN_KEY); } catch { /* ignore */ }
    throw new Error("Garmin rejected the token");
  }
  if (!res.ok) throw new Error(`Garmin ${path.split("/")[1] ?? path}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

// --- Parsing --------------------------------------------------------------------

/** The local calendar date, yyyy-MM-dd. */
export function localDate(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => n.toString().padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** "2026-08-31 22:01:18", GMT without a suffix. */
function gmt(s: string | null | undefined): number | undefined {
  if (s === null || s === undefined) return undefined;
  const ms = Date.parse(`${s.replace(" ", "T")}Z`);
  return Number.isFinite(ms) ? ms : undefined;
}

/*
 * Garmin's answers, as far as Varg reads them. Every field may be missing or
 * null (Garmin's "no data"); one that is there must be the type said here,
 * or the answer is refused with why. Fields Varg does not read are ignored.
 */
const num = z.number().nullish();
const RawActivitySchema = z.object({
  activityId: z.int().nullish(),
  activityName: z.string().nullish(),
  activityType: z.object({ typeKey: z.string().nullish() }).nullish(),
  beginTimestamp: num,
  startTimeGMT: z.string().nullish(),
  elapsedDuration: num,
  duration: num,
  distance: num,
  calories: num,
  averageHR: num,
  maxHR: num,
  avgPower: num,
  normPower: num,
  hrTimeInZone_1: num,
  hrTimeInZone_2: num,
  hrTimeInZone_3: num,
  hrTimeInZone_4: num,
  hrTimeInZone_5: num,
  aerobicTrainingEffect: num,
  anaerobicTrainingEffect: num,
  trainingEffectLabel: z.string().nullish(),
  activityTrainingLoad: num,
  trainingStressScore: num,
  intensityFactor: num,
  vO2MaxValue: num,
  lactateThresholdBpm: num,
  maxAvgPower_1: num, maxAvgPower_5: num, maxAvgPower_10: num, maxAvgPower_30: num, maxAvgPower_60: num,
  maxAvgPower_120: num, maxAvgPower_300: num, maxAvgPower_600: num, maxAvgPower_1200: num, maxAvgPower_1800: num,
  maxAvgPower_3600: num, maxAvgPower_7200: num,
  averageBikingCadenceInRevPerMinute: num,
  averageRunningCadenceInStepsPerMinute: num,
  averageSpeed: num,
  elevationGain: num,
  avgRespirationRate: num,
  differenceBodyBattery: num,
  moderateIntensityMinutes: num,
  vigorousIntensityMinutes: num,
  totalReps: num,
  totalSets: num,
  summarizedExerciseSets: z.array(z.object({ category: z.string().nullish(), reps: num, sets: num, maxWeight: num })).nullish(),
});
const RawDetailSchema = z.object({ summaryDTO: z.object({ functionalThresholdPower: num }).nullish() });
const RawSleepCore = z.object({
  sleepTimeSeconds: num,
  sleepScores: z.object({ overall: z.object({ value: num }).nullish() }).nullish(),
});
const RawSleepSchema = RawSleepCore.extend({ dailySleepDTO: RawSleepCore.nullish() });
const RawHrvSchema = z.object({
  hrvSummary: z.object({ lastNightAvg: num, weeklyAvg: num, status: z.string().nullish() }).nullish(),
});
const RawDailySchema = z.object({ bodyBatteryAtWakeTime: num, bodyBatteryMostRecentValue: num, restingHeartRate: num });

/** null and undefined alike are "no data". */
const has = (v: number | null | undefined): number | undefined => (v === null ? undefined : v);
const has_s = (v: string | null | undefined): string | undefined => (v === null ? undefined : v);

/**
 * One entry from the activity search, trimmed. `activity` is undefined when
 * it has no usable window (a manual entry with no start); `problem` says why
 * when Garmin sent a field of the wrong type.
 */
export function readActivity(raw: unknown): { activity?: GarminActivity; problem?: string } {
  const parsed = parseAs(RawActivitySchema, raw, "activity");
  if (!parsed.ok) return { problem: parsed.problems.join("; ") };
  const a = parsed.value;
  const id = has(a.activityId);
  const start = has(a.beginTimestamp) ?? gmt(a.startTimeGMT);
  const seconds = has(a.elapsedDuration) ?? has(a.duration);
  if (id === undefined || start === undefined || seconds === undefined) return {};
  const zones = [a.hrTimeInZone_1, a.hrTimeInZone_2, a.hrTimeInZone_3, a.hrTimeInZone_4, a.hrTimeInZone_5].map((z) => has(z) ?? 0);
  const name = has_s(a.activityName);
  const meters = has(a.distance);
  const curve: [number, number | null | undefined][] = [
    [1, a.maxAvgPower_1], [5, a.maxAvgPower_5], [10, a.maxAvgPower_10], [30, a.maxAvgPower_30], [60, a.maxAvgPower_60],
    [120, a.maxAvgPower_120], [300, a.maxAvgPower_300], [600, a.maxAvgPower_600], [1200, a.maxAvgPower_1200],
    [1800, a.maxAvgPower_1800], [3600, a.maxAvgPower_3600], [7200, a.maxAvgPower_7200],
  ];
  const bestPower = curve.flatMap(([s, w]): [number, number][] => (w !== null && w !== undefined && w > 0 ? [[s, w]] : []));
  const sets = (a.summarizedExerciseSets ?? []).flatMap((x) => {
    const category = has_s(x.category);
    return category === undefined ? [] : [{ category, reps: has(x.reps), sets: has(x.sets), maxWeight: kg(has(x.maxWeight)) }];
  });
  return {
    activity: {
      id,
      name: name !== undefined && name.trim() !== "" ? name : "Garmin activity",
      type: has_s(a.activityType?.typeKey) ?? "other",
      start,
      seconds,
      // Zero distance (strength, yoga) means none, not a 0 km outing.
      meters: meters !== undefined && meters > 0 ? meters : undefined,
      kcal: has(a.calories),
      avgHr: has(a.averageHR),
      maxHr: has(a.maxHR),
      avgPower: has(a.avgPower),
      normPower: has(a.normPower),
      hrZones: zones.some((z) => z > 0) ? zones : undefined,
      aerobicTe: has(a.aerobicTrainingEffect),
      anaerobicTe: has(a.anaerobicTrainingEffect),
      teLabel: has_s(a.trainingEffectLabel),
      load: has(a.activityTrainingLoad),
      tss: has(a.trainingStressScore),
      intensityFactor: has(a.intensityFactor),
      vo2max: has(a.vO2MaxValue),
      ltHr: has(a.lactateThresholdBpm),
      bestPower: bestPower.length > 0 ? bestPower : undefined,
      avgCadence: has(a.averageBikingCadenceInRevPerMinute) ?? has(a.averageRunningCadenceInStepsPerMinute),
      avgSpeed: has(a.averageSpeed),
      elevationGain: has(a.elevationGain),
      avgRespiration: has(a.avgRespirationRate),
      bodyBattery: has(a.differenceBodyBattery),
      moderateMinutes: has(a.moderateIntensityMinutes),
      vigorousMinutes: has(a.vigorousIntensityMinutes),
      reps: has(a.totalReps),
      sets: has(a.totalSets),
      exerciseSets: sets.length > 0 ? sets : undefined,
    },
  };
}

/** The activity, if it has a usable window and reads. */
export function parseActivity(raw: unknown): GarminActivity | undefined {
  return readActivity(raw).activity;
}

export function isRide(a: GarminActivity): boolean {
  return /cycl|bik|ride|spin/i.test(a.type);
}

/** "indoor_cycling" → "Indoor cycling". */
export function typeLabel(type: string): string {
  const s = type.replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// --- Matching Varg sessions to the watch ----------------------------------------

/** A finished session's window, ms UTC; undefined while it is still open. */
function sessionWindow(s: Session): [number, number] | undefined {
  if (!s.finishedAt) return undefined;
  const a = new Date(s.date).getTime(), b = new Date(s.finishedAt).getTime();
  return Number.isFinite(a) && Number.isFinite(b) && b > a ? [a, b] : undefined;
}

/** Seconds the two windows share. */
export function overlapSeconds(a: [number, number], b: [number, number]): number {
  return Math.max(0, Math.min(a[1], b[1]) - Math.max(a[0], b[0])) / 1000;
}

/** Shorter shared time than this is a coincidence, not the same workout. */
export const MIN_OVERLAP_S = 60;

/**
 * Pair each finished session with the watch activity it overlaps most.
 * The watch and Varg are started by hand, independently, so start times
 * never line up; the shared time does. Each activity goes to one session
 * at most, the pairs with the most shared time first.
 */
export function matchSessions(sessions: Session[], activities: GarminActivity[]): Map<string, GarminActivity> {
  const pairs: { session: string; activity: GarminActivity; overlap: number }[] = [];
  for (const s of sessions) {
    const w = sessionWindow(s);
    if (!w) continue;
    for (const a of activities) {
      const overlap = overlapSeconds(w, [a.start, a.start + a.seconds * 1000]);
      if (overlap >= MIN_OVERLAP_S) pairs.push({ session: s.id, activity: a, overlap });
    }
  }
  pairs.sort((x, y) => y.overlap - x.overlap);
  const out = new Map<string, GarminActivity>();
  const taken = new Set<number>();
  for (const p of pairs) {
    if (out.has(p.session) || taken.has(p.activity.id)) continue;
    out.set(p.session, p.activity);
    taken.add(p.activity.id);
  }
  return out;
}

// --- Sync ----------------------------------------------------------------------

/**
 * Every activity Garmin has, once (Spec: FRM-8); after that, the days since
 * the last sync, a few overlapped. Activities are kept for good: the cache
 * only grows, so the history behind the Form never shortens.
 */
async function syncActivities(token: string): Promise<{ activities: GarminActivity[]; problems: string[]; complete: boolean }> {
  const now = Date.now();
  const full = state.activitiesComplete !== true || state.activities.length === 0 || state.lastSync === undefined;
  const range = full || state.lastSync === undefined
    ? {}
    : { startDate: localDate(new Date(state.lastSync).getTime() - RESYNC_OVERLAP_DAYS * 864e5), endDate: localDate(now + 864e5) };
  const fetched: GarminActivity[] = [];
  const problems: string[] = [];
  let ended = false;
  for (let page = 0; page < (full ? MAX_HISTORY_PAGES : MAX_PAGES); page++) {
    const answer = await get(token, "/activitylist-service/activities/search/activities", z.array(z.unknown()), {
      start: page * PAGE,
      limit: PAGE,
      ...range,
    });
    const rows = answer ?? [];
    for (const r of rows) {
      const read = readActivity(r);
      if (read.activity) fetched.push(read.activity);
      if (read.problem !== undefined) problems.push(read.problem);
    }
    if (rows.length < PAGE) { ended = true; break; }
  }
  const byId = new Map(state.activities.map((a) => [a.id, a]));
  for (const a of fetched) byId.set(a.id, a);
  return { activities: [...byId.values()].sort((a, b) => b.start - a.start), problems, complete: !full || ended };
}

/**
 * FTP is not in the profile; each ride records the FTP in force when it
 * was ridden. The newest ride that has one is the current figure.
 */
async function fetchFtp(token: string): Promise<GarminFtp> {
  const answer = await get(token, "/activitylist-service/activities/search/activities", z.array(z.unknown()), {
    start: 0,
    limit: 5,
    activityType: "cycling",
  });
  const rides = (answer ?? []).map(parseActivity).filter((a): a is GarminActivity => a !== undefined);
  if (rides.length === 0) throw new Error("No rides on Garmin yet, so no FTP to take");
  for (const ride of rides) {
    const detail = await get(token, `/activity-service/activity/${ride.id}`, RawDetailSchema);
    const watts = has(detail?.summaryDTO?.functionalThresholdPower);
    if (watts != null && watts >= 50 && watts <= 600) {
      return { watts: Math.round(watts), activityId: ride.id, activityName: ride.name, rideStart: ride.start };
    }
  }
  throw new Error(`None of your last ${rides.length} rides on Garmin carries an FTP`);
}

async function fetchReadiness(token: string): Promise<GarminReadiness> {
  const date = localDate(Date.now());
  const r: GarminReadiness = { date, errors: [] };
  const part = async (what: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      r.errors.push(`${what}: ${errorText(e)}`);
    }
  };
  await Promise.all([
    part("Sleep", async () => {
      // The spec returns the sleep object itself; older responses wrapped it.
      const raw = await get(token, "/sleep-service/sleep/dailySleep", RawSleepSchema, { date });
      const s = raw?.dailySleepDTO ?? raw;
      r.sleepSeconds = has(s?.sleepTimeSeconds);
      r.sleepScore = has(s?.sleepScores?.overall?.value);
    }),
    part("HRV", async () => {
      const h = await get(token, `/hrv-service/hrv/${date}`, RawHrvSchema);
      r.hrvLastNight = has(h?.hrvSummary?.lastNightAvg);
      r.hrvWeekly = has(h?.hrvSummary?.weeklyAvg);
      r.hrvStatus = has_s(h?.hrvSummary?.status);
    }),
    part("Daily summary", async () => {
      const d = await get(token, "/usersummary-service/usersummary/daily", RawDailySchema, { calendarDate: date });
      r.bodyBatteryAtWake = has(d?.bodyBatteryAtWakeTime);
      r.bodyBatteryNow = has(d?.bodyBatteryMostRecentValue);
      r.restingHr = has(d?.restingHeartRate);
    }),
  ]);
  return r;
}

/** `day` moved by `n` local days. */
function shiftDay(day: string, n: number): string {
  const [y, m, d] = day.split("-").map((x) => Number.parseInt(x, 10));
  return localDate(new Date(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + n, 12).getTime());
}

/** A year back on the first sync (Garmin's daily summaries answer at most a year). */
const DAY_HISTORY = 364;

/** A patch that measured something, not just a date Garmin answered for. */
const measured = (p: DayPatch) => Object.entries(p).some(([k, v]) => k !== "date" && v !== undefined);

/**
 * The day-by-day record since the last sync (a week overlapped), or a year
 * on the first; then, while Garmin still has older days, one more year
 * before the oldest asked for (Spec: FRM-8). A year with nothing measured
 * in it is the start of the owner's history.
 */
// Spec: FRM-1, FRM-8
async function syncDays(token: string): Promise<{ patches: DayPatch[]; errors: string[]; daysFrom: string; daysComplete: boolean; daysSyncedTo: string | undefined }> {
  const today = localDate(Date.now());
  // Fetched in full up to here; a sync with a failed part did not move it, so the gap is fetched again.
  const last = state.days.length > 0 ? state.daysSyncedTo : undefined;
  const first = last === undefined;
  const from = first ? shiftDay(today, -DAY_HISTORY) : shiftDay(last < today ? last : today, -DAYS_OVERLAP);
  const recent = await fetchDayRange(token, from, today);
  const syncedTo = recent.errors.length === 0 ? today : state.daysSyncedTo;
  const oldest = state.daysFrom ?? (first ? from : (state.days[0]?.date ?? from));
  if (first || state.daysComplete === true || recent.errors.length > 0) {
    return { ...recent, daysFrom: oldest, daysComplete: state.daysComplete === true, daysSyncedTo: syncedTo };
  }
  const end = shiftDay(oldest, -1);
  const start = shiftDay(oldest, -DAY_HISTORY - 1);
  const older = await fetchDayRange(token, start, end);
  const limit = shiftDay(today, -365 * MAX_HISTORY_YEARS);
  // A year with a failed part says nothing certain about where the history starts: try it again.
  const failed = older.errors.length > 0;
  return {
    patches: [...recent.patches, ...older.patches],
    errors: [...recent.errors, ...older.errors],
    daysFrom: failed ? oldest : start,
    daysComplete: !failed && (!older.patches.some(measured) || start <= limit),
    daysSyncedTo: syncedTo,
  };
}

/** Every day part for [from, to]: each part, and each month of a part, fails on its own and says so. */
async function fetchDayRange(token: string, from: string, today: string): Promise<{ patches: DayPatch[]; errors: string[] }> {
  const patches: DayPatch[] = [];
  const errors: string[] = [];
  const part = async (what: string, fn: () => Promise<{ values: DayPatch[]; problems: string[] }>) => {
    try {
      const r = await fn();
      patches.push(...r.values);
      if (r.problems.length > 0) errors.push(`${what}: ${r.problems.length} unreadable (${r.problems[0] ?? ""})`);
    } catch (e) {
      // Paused: every later part fails the same way; say it once.
      if (e instanceof RateLimited) { if (!errors.includes(e.message)) errors.push(e.message); return; }
      errors.push(`${what}: ${errorText(e)}`);
    }
  };
  const monthly = (what: string, fn: (a: string, b: string) => Promise<{ values: DayPatch[]; problems: string[] }>) =>
    (async () => {
      for (const [a, b] of spans(from, today, SPAN_DAYS, shiftDay)) await part(`${what} ${a}`, () => fn(a, b));
    })();
  await Promise.all([
    part("Daily summaries", async () => readDailies(await get(token, "/usersummary-service/v2/dailysummaries", RawDailiesV2, { startDate: from, endDate: today }))),
    monthly("HRV", async (a, b) => readHrvRange(await get(token, `/hrv-service/hrv/daily/${a}/${b}`, RawHrvRange))),
    monthly("Sleep", async (a, b) => readSleeps(await get(token, "/sleep-service/sleep/dailySleepSummariesByDate", z.array(z.unknown()), { startDate: a, endDate: b }))),
    monthly("VO2max", async (a, b) => readVo2(await get(token, `/metrics-service/metrics/maxmet/daily/${a}/${b}`, z.array(z.unknown())))),
    part("Weight", async () => readWeights(await get(token, `/weight-service/weight/range/${from}/${today}`, RawWeightRange))),
  ]);
  return { patches, errors };
}

/** Heart-rate zones and Fitness Age: small, fetched whole every sync. */
async function fetchProfile(token: string): Promise<{ zones?: GarminState["zones"]; fitnessAge?: GarminState["fitnessAge"]; errors: string[] }> {
  const errors: string[] = [];
  const out: { zones?: GarminState["zones"]; fitnessAge?: GarminState["fitnessAge"]; errors: string[] } = { errors };
  await Promise.all([
    (async () => {
      try {
        const r = readZones(await get(token, "/biometric-service/heartRateZones/v2", z.array(z.unknown())));
        if (r.values.length > 0) out.zones = r.values;
        if (r.problems.length > 0) errors.push(`Zones: ${r.problems[0] ?? ""}`);
      } catch (e) { errors.push(`Zones: ${errorText(e)}`); }
    })(),
    (async () => {
      try {
        // The docs show a list; Garmin answers one object. Either reads.
        const raw = await get(token, `/fitnessage-service/fitnessage/v2/${localDate(Date.now())}`, z.union([z.array(z.unknown()), z.looseObject({})]), { fullHistoryScan: "true" });
        const r = readFitnessAge(raw === undefined ? [] : Array.isArray(raw) ? raw : [raw]);
        if (r.value) out.fitnessAge = r.value;
        if (r.problems.length > 0) errors.push(`Fitness Age: ${r.problems[0] ?? ""}`);
      } catch (e) { errors.push(`Fitness Age: ${errorText(e)}`); }
    })(),
  ]);
  return out;
}

/**
 * Worth reading the file of: steady-state work long enough to judge drift,
 * with heart rate and an output (power, or distance for speed).
 */
export function wantsStream(a: GarminActivity): boolean {
  return a.avgHr !== undefined && a.seconds >= WARMUP_S + MIN_ANALYSED_S && (a.avgPower !== undefined || a.meters !== undefined);
}

/** The activities still to read in detail, newest first: all of them, over the syncs. */
// Spec: FRM-2, FRM-8
export function detailsDue(activities: readonly GarminActivity[], details: readonly GarminDetail[], now: number): GarminActivity[] {
  const byId = new Map(details.map((d) => [d.id, d]));
  return activities
    .filter((a) => {
      const d = byId.get(a.id);
      return d === undefined || isDetailStale(d, now);
    })
    .sort((a, b) => b.start - a.start)
    .slice(0, DETAILS_PER_SYNC);
}

/** One activity's detail and, when it is worth it, its file, measured in the worker. */
// Spec: FRM-2, FRM-3
async function readActivityDetail(token: string, a: GarminActivity): Promise<GarminDetail> {
  const at = new Date().toISOString();
  try {
    const detail = readDetail(await get(token, `/activity-service/activity/${a.id}`, RawActivityDetail));
    if (!wantsStream(a)) return { id: a.id, at, ...detail };
    try {
      const stream = await readFitMetrics(await getBytes(token, `/download-service/files/activity/${a.id}`));
      return { id: a.id, at, ...detail, stream };
    } catch (e) {
      if (e instanceof RateLimited) throw e;
      return { id: a.id, at, ...detail, problem: `${a.name}: file: ${errorText(e)}` };
    }
  } catch (e) {
    // Garmin's limit is not this activity's fault: it stays due, unread.
    if (e instanceof RateLimited) throw e;
    return { id: a.id, at, problem: `${a.name}: ${errorText(e)}` };
  }
}

async function syncDetails(token: string, activities: readonly GarminActivity[]): Promise<{ details: GarminDetail[]; error?: string }> {
  const due = detailsDue(activities, state.details, Date.now());
  const read: GarminDetail[] = [];
  let error: string | undefined;
  // One at a time (the request queue spaces them); a rate limit stops here, the rest stay due.
  for (const a of due) {
    try {
      read.push(await readActivityDetail(token, a));
    } catch (e) {
      error = errorText(e);
      break;
    }
  }
  const byId = new Map(state.details.map((d) => [d.id, d]));
  for (const d of read) byId.set(d.id, d);
  // Details of activities gone from the cache go with them.
  const ids = new Set(activities.map((a) => a.id));
  return { details: [...byId.values()].filter((d) => ids.has(d.id)), ...(error !== undefined ? { error } : {}) };
}

let running: Promise<void> | null = null;

/**
 * Pull everything. Without `force`, skips when there is no key or the
 * last attempt was recent. Each part fails on its own; a token failure
 * fails the lot, and says so.
 */
export function syncGarmin(force = false): Promise<void> {
  const key = loadGarminKey();
  if (!key) return Promise.resolve();
  if (running) return running;
  if (!force && state.lastAttempt && Date.now() - new Date(state.lastAttempt).getTime() < SYNC_EVERY_MS) {
    return Promise.resolve();
  }
  // Garmin asked to wait: even Sync now waits, or it only earns another refusal.
  const paused = state.pausedUntil !== undefined ? new Date(state.pausedUntil).getTime() : 0;
  if (paused > Date.now()) {
    pausedUntil = Math.max(pausedUntil, paused);
    return Promise.resolve();
  }
  running = (async () => {
    const t0 = Date.now();
    const before = { activities: state.activities.length, days: state.days.length, read: state.details.filter((d) => d.problem === undefined).length };
    setState({ syncing: true, lastAttempt: new Date().toISOString(), pausedUntil: undefined });
    try {
      const token = await bearer(key);
      const [synced, readiness, ftp, days, profile] = await Promise.all([
        // Every part fails on its own: a refused activity list keeps the cached ones.
        syncActivities(token).catch((e: unknown) => ({ activities: state.activities, problems: [], complete: state.activitiesComplete === true, error: errorText(e) })),
        fetchReadiness(token),
        fetchFtp(token).then(
          (f) => ({ ok: f }),
          (e: unknown) => ({ err: errorText(e) }),
        ),
        syncDays(token),
        fetchProfile(token),
      ]);
      const dayErrors = [...("error" in synced ? [`Activities: ${synced.error}`] : []), ...days.errors, ...profile.errors];
      const patch: Partial<GarminState> = {
        activities: synced.activities,
        activitiesComplete: synced.complete,
        daysFrom: days.daysFrom,
        daysComplete: days.daysComplete,
        daysSyncedTo: days.daysSyncedTo,
        problems: synced.problems.length > 0 ? synced.problems : undefined,
        readiness,
        days: mergeDays(state.days, days.patches),
        dayErrors: dayErrors.length > 0 ? dayErrors : undefined,
        zones: profile.zones ?? state.zones,
        fitnessAge: profile.fitnessAge ?? state.fitnessAge,
        lastSync: new Date().toISOString(),
        error: undefined,
      };
      if ("ok" in ftp) {
        patch.ftp = ftp.ok;
        patch.ftpError = undefined;
        if (state.followFtp && loadFtp() !== ftp.ok.watts) saveFtp(ftp.ok.watts);
      } else {
        patch.ftpError = ftp.err;
      }
      setState(patch);
      applyZones();
      // The details come second: the Den and the Saga have the rest meanwhile.
      const details = await syncDetails(token, synced.activities);
      const errors = [...dayErrors, ...(details.error !== undefined ? [`Details: ${details.error}`] : [])];
      setState({ details: details.details, dayErrors: errors.length > 0 ? [...new Set(errors)] : undefined });
      // Spec: DIA-2
      const read = state.details.filter((d) => d.problem === undefined).length;
      note("garmin", `Sync in ${Math.round((Date.now() - t0) / 1000)} s: ${state.activities.length} activities (+${state.activities.length - before.activities}${state.activitiesComplete === true ? "" : ", history still coming"}), ${state.days.length} days (+${state.days.length - before.days}, from ${state.daysFrom ?? "?"}${state.daysComplete === true ? ", complete" : ""}), ${read} read in detail (+${read - before.read})`);
      for (const err of new Set(errors)) note("garmin", err);
      for (const d of details.details) if (d.problem !== undefined && d.at >= new Date(t0).toISOString()) note("garmin", `Activity ${d.id}: ${d.problem}`);
    } catch (e) {
      noteError("garmin", "Sync failed", e);
      setState({ error: errorText(e) });
    } finally {
      if (pausedUntil > Date.now()) note("garmin", `Rate limited: paused until ${new Date(pausedUntil).toISOString()}`);
      // A rate limit anywhere pauses the next syncs until Garmin allows them; they carry on from there.
      setState({ syncing: false, pausedUntil: pausedUntil > Date.now() ? new Date(pausedUntil).toISOString() : undefined });
      running = null;
    }
  })();
  return running;
}
