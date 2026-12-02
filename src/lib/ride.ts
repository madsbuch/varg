/**
 * Indoor-bike rides: zones from FTP, the ride's live progress, and what a
 * finished ride logs. Pure — the ride player feeds it the clock and the
 * bike's meter.
 */
import type { Intensity, Plan, RideSegment, Session, Template } from "../types";
import { ranPlan } from "./plan";
import { hrZoneRange } from "./hr";
import type { HrZones } from "./hr";
import { newSession, uid } from "./store";
import { formatSeconds, parseWhole } from "./units";
import { kvGet, kvSet } from "./kv";

const FTP_KEY = "varg.ftp.v1";
/** The owner's FTP when rides shipped (Garmin estimate). Changed in Settings. */
export const DEFAULT_FTP = 283;

export function loadFtp(): number {
  try {
    const v = parseWhole(kvGet(FTP_KEY) ?? "");
    return v !== undefined && v >= 50 && v <= 600 ? v : DEFAULT_FTP;
  } catch {
    return DEFAULT_FTP;
  }
}

export function saveFtp(ftp: number): void {
  try {
    kvSet(FTP_KEY, Math.round(ftp).toString());
  } catch {
    // remembered for this session only
  }
}

/** Coggan power zones, as % of FTP: the upper bound of each. */
const ZONES = [
  { zone: 1, name: "Recovery", upTo: 55 },
  { zone: 2, name: "Endurance", upTo: 75 },
  { zone: 3, name: "Tempo", upTo: 90 },
  { zone: 4, name: "Threshold", upTo: 105 },
  { zone: 5, name: "VO2 max", upTo: 120 },
  { zone: 6, name: "Anaerobic", upTo: Infinity },
] as const;

export function zoneOf(watts: number, ftp: number): { zone: number; name: string } {
  const pct = (watts / ftp) * 100;
  const z = ZONES.find((x) => pct <= x.upTo) ?? ZONES[5];
  return { zone: z.zone, name: z.name };
}

/** The zones in watts for this FTP; the top one has no upper bound. */
export function zoneTable(ftp: number): { zone: number; name: string; from: number; to: number | null }[] {
  let from = 0;
  return ZONES.map((z) => {
    const to = z.upTo === Infinity ? null : Math.round((ftp * z.upTo) / 100);
    const row = { zone: z.zone, name: z.name, from, to };
    from = (to ?? 0) + 1;
    return row;
  });
}

/** A segment's target in watts for this FTP, rounded to 5 W. */
export function targetWatts(seg: RideSegment, ftp: number): [number, number] {
  const r = (pct: number) => Math.round((ftp * pct) / 100 / 5) * 5;
  return [r(seg.ftp[0]), r(seg.ftp[1])];
}

export type Fit = "below" | "in" | "above";
export function fit(watts: number, target: [number, number]): Fit {
  return watts < target[0] ? "below" : watts > target[1] ? "above" : "in";
}

/** "40 minutes", "3 minutes 30 seconds", "20 seconds", "200 kilocalories". */
export function spokenAmount(seg: RideSegment): string {
  if (seg.kcal !== undefined) return `${seg.kcal} kilocalories`;
  const s = seg.seconds ?? 0;
  const m = Math.floor(s / 60), r = s % 60;
  const part = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  if (m && r) return `${part(m, "minute")} ${part(r, "second")}`;
  return m ? part(m, "minute") : part(r, "second");
}

/** The amount on screen: "40:00" or "200 kcal". */
export function shownAmount(seg: RideSegment): string {
  return seg.kcal !== undefined ? `${seg.kcal} kcal` : formatSeconds(seg.seconds ?? 0);
}

/** What the voice says for a segment, as the lead-in or ahead of it. */
export function rideLine(seg: RideSegment, first: boolean): string {
  return `${first ? "First" : "Next"}: ${seg.label}, ${spokenAmount(seg)}`;
}

/** Seconds a ride's timed segments take; undefined if any is a kcal target. */
export function rideSeconds(segments: RideSegment[]): number | undefined {
  let total = 0;
  for (const s of segments) {
    if (s.seconds === undefined) return undefined;
    total += s.seconds;
  }
  return total;
}

/**
 * What is left of the whole ride from block `idx`, `segElapsed` seconds and
 * `segKcal` kcal into it: the timed blocks' seconds and the kcal blocks'
 * kcal, kept apart because a kcal block's time is unknowable ahead.
 */
export function rideLeft(
  segments: RideSegment[],
  idx: number,
  segElapsed: number,
  segKcal: number,
): { seconds: number; kcal: number } {
  let seconds = 0, kcal = 0;
  segments.forEach((s, i) => {
    if (i < idx) return;
    if (s.seconds !== undefined) seconds += i === idx ? Math.max(0, s.seconds - segElapsed) : s.seconds;
    else kcal += i === idx ? Math.max(0, (s.kcal ?? 0) - segKcal) : (s.kcal ?? 0);
  });
  return { seconds, kcal };
}

export interface RideConfig {
  title: string;
  templateId: string;
  /** The program as started: the session keeps it, whatever happens to the program later. */
  program?: Template;
  segments: RideSegment[];
  race: boolean;
  /** Connected in the pre-ride step; false when the rider chose to ride without it. */
  withBike: boolean;
  /** The strap connected in the pre-ride step; false when riding without it. */
  withHr: boolean;
  /** The bike console: one open block (FREE_RIDE), clock counting up, no cues. */
  free?: boolean;
}

/**
 * The one block of a free ride. It has neither seconds nor kcal, so RideRun
 * never ends it; the rider finishes with Stop & save. Its target is never shown.
 */
export const FREE_RIDE: RideSegment = { label: "Free ride", ftp: [0, 0] };

/** One segment as ridden: how long it took, its average power and kcal. */
export interface SegmentResult {
  seconds: number;
  kcal: number;
  avgPower: number;
  /** Share of the segment's measured seconds spent inside the target. */
  inTarget: number;
  /** Ended early with Next instead of on its time or kcal. */
  skipped?: boolean;
}

const FINISHED = "Ride · finished";
/** Reached the end, but not as written: a block skipped or restarted. */
const COMPLETED = "Ride · completed";

/**
 * The session a ride logs: one unchecked Spin Bike set per segment ridden,
 * carrying its time, and a note with the numbers that matter — time,
 * average power, kcal, and how much of it was on target.
 *
 * A ride with any block skipped or restarted is "completed", never
 * "finished": only a ride ridden as written can be a best time. A block
 * skipped before it was ridden at all logs no set.
 */
export function recordedRide(
  cfg: RideConfig,
  results: SegmentResult[],
  startedAt: string,
  exerciseId: string,
  ftp: number,
  finished: boolean,
  restarts = 0,
): Session {
  const session = newSession(cfg.title);
  session.date = startedAt;
  session.finishedAt = new Date().toISOString();
  session.templateId = cfg.templateId;
  if (cfg.program) session.program = cfg.program;
  const ridden = results.filter((r) => !r.skipped || r.seconds >= 1);
  session.entries = ridden.length
    ? [{ id: uid("entry"), exerciseId, sets: ridden.map((r) => ({ id: uid("set"), done: false, seconds: Math.round(r.seconds) })) }]
    : [];
  const skipped = results.filter((r) => r.skipped).length;
  const seconds = results.reduce((a, r) => a + r.seconds, 0);
  const kcal = results.reduce((a, r) => a + r.kcal, 0);
  const work = results.reduce((a, r) => a + r.avgPower * r.seconds, 0);
  const onTarget = seconds > 0 ? results.reduce((a, r) => a + r.inTarget * r.seconds, 0) / seconds : 0;
  const parts = cfg.free
    ? [
      `Free ride · ${formatSeconds(seconds)}`,
      `${Math.round(kcal)} kcal`,
      `avg ${Math.round(seconds > 0 ? work / seconds : 0)} W`,
    ]
    : [
      `${!finished ? "Ride · stopped" : skipped || restarts ? COMPLETED : FINISHED} in ${formatSeconds(seconds)}`,
      `${Math.round(kcal)} kcal`,
      `avg ${Math.round(seconds > 0 ? work / seconds : 0)} W`,
      `${Math.round(onTarget * 100)}% on target`,
      `FTP ${ftp}`,
    ];
  const plural = (n: number, what: string) => `${n} block${n === 1 ? "" : "s"} ${what}`;
  if (skipped) parts.push(plural(skipped, "skipped"));
  if (restarts) parts.push(plural(restarts, "restarted"));
  session.note = parts.join(" · ");
  return session;
}

/** Total time of a finished race of `segments` segments, if `s` is one. */
export function rideTime(s: Session, segments: number): number | undefined {
  if (!s.finishedAt || !s.note?.startsWith(FINISHED)) return undefined;
  const sets = s.entries.flatMap((e) => e.sets);
  if (sets.length !== segments) return undefined;
  return sets.reduce((a, x) => a + (x.seconds ?? 0), 0);
}

export function bestRide(sessions: Session[], templateId: string, segments: number, excludeStartedAt?: string, plan?: Plan): number | undefined {
  let best: number | undefined;
  for (const s of sessions) {
    if (s.templateId !== templateId || s.date === excludeStartedAt || !ranPlan(s, plan)) continue;
    const t = rideTime(s, segments);
    if (t != null && (best == null || t < best)) best = t;
  }
  return best;
}

/** The bits of the bike meter a ride needs (RideMeter in bike.ts). */
export interface Meter {
  power: number;
  kcal: number;
  kj: number;
  /** Wall-clock ms of the last packet; 0 if none yet. */
  lastAt: number;
}

/**
 * A ride in progress. The player calls `tick` with the workout clock (ride
 * seconds, lead-in and pauses excluded) and the bike meter; segments end on
 * their time or their kcal, and each finished one is kept as a result.
 */
export class RideRun {
  idx = 0;
  results: SegmentResult[] = [];
  /** Blocks restarted with Back; a ride with any is not ridden as written. */
  restarts = 0;
  private segStart = 0;
  private kcalStart = 0;
  private kjStart = 0;
  private measured = 0;
  private inTarget = 0;
  private lastT = 0;

  constructor(readonly segments: RideSegment[], readonly ftp: number, readonly zones: HrZones | null = null) {}

  get done(): boolean {
    return this.idx >= this.segments.length;
  }
  get segment(): RideSegment | undefined {
    return this.segments[this.idx];
  }
  /** Ride seconds at which the current segment started. */
  get segmentStart(): number {
    return this.segStart;
  }
  /** Seconds into the current segment. */
  elapsed(t: number): number {
    return Math.max(0, t - this.segStart);
  }
  /** kcal burned in the current segment. */
  kcalIn(meter: Meter): number {
    return Math.max(0, meter.kcal - this.kcalStart);
  }
  /** Average power over the current segment so far. */
  avgPowerIn(t: number, meter: Meter): number {
    const s = this.elapsed(t);
    return s > 0 ? (Math.max(0, meter.kj - this.kjStart) * 1000) / s : 0;
  }
  /** Share of the current segment's measured time inside the target; null before any. */
  get onTarget(): number | null {
    return this.measured > 0 ? this.inTarget / this.measured : null;
  }

  /**
   * Advance to `t`. `live` says whether the bike is sending data now; only
   * then does time count towards "on target". A heart-rate block counts on
   * `bpm` instead — the heart rate at `now`, null without a reading.
   * Returns the segments that ended during this tick (usually none, at
   * most a few on a long gap).
   */
  tick(t: number, meter: Meter, live: boolean, now: number, bpm: number | null = null): number {
    let ended = 0;
    const dt = Math.max(0, t - this.lastT);
    this.lastT = t;
    const seg = this.segment;
    if (seg?.hrZone !== undefined) {
      if (bpm !== null && dt > 0 && this.zones) {
        this.measured += dt;
        if (fit(bpm, hrZoneRange(this.zones, seg.hrZone)) === "in") this.inTarget += dt;
      }
    } else if (seg && live && dt > 0 && now - meter.lastAt < 3000) {
      this.measured += dt;
      if (fit(meter.power, targetWatts(seg, this.ftp)) === "in") this.inTarget += dt;
    }
    for (;;) {
      const s = this.segment;
      if (!s) break;
      const timeUp = s.seconds !== undefined && t - this.segStart >= s.seconds;
      const kcalUp = s.kcal !== undefined && this.kcalIn(meter) >= s.kcal;
      if (!timeUp && !kcalUp) break;
      // A timed segment ends exactly on its time, so a long gap (standby)
      // is attributed segment by segment instead of all to one.
      this.finish(s.seconds !== undefined ? this.segStart + s.seconds : t, meter);
      ended++;
    }
    return ended;
  }

  /** End the current segment now — the manual Done for a kcal target. */
  complete(t: number, meter: Meter): void {
    if (this.segment) this.finish(t, meter);
  }

  /** Next: end the current block now, marked skipped, and start the next. */
  skip(t: number, meter: Meter): void {
    if (this.segment) this.finish(t, meter, true);
  }

  /** Back skips to the previous block only within this many seconds of a block's start. */
  static readonly BACK_GRACE = 3;

  /**
   * Back, as in a media player: restart the current block, or — within
   * BACK_GRACE seconds of its start — drop it and the previous block's
   * result and ride that one again from its start.
   */
  back(t: number, meter: Meter): void {
    if (this.elapsed(t) <= RideRun.BACK_GRACE && this.idx > 0) {
      this.results.pop();
      this.idx--;
    }
    this.restarts++;
    this.begin(t, meter);
  }

  private finish(at: number, meter: Meter, skipped = false): void {
    const seconds = Math.max(0, at - this.segStart);
    const kj = meter.kj - this.kjStart;
    this.results.push({
      seconds,
      kcal: this.kcalIn(meter),
      avgPower: seconds > 0 ? (kj * 1000) / seconds : 0,
      inTarget: this.measured > 0 ? this.inTarget / this.measured : 0,
      ...(skipped ? { skipped: true } : {}),
    });
    this.idx++;
    this.begin(at, meter);
  }

  private begin(at: number, meter: Meter): void {
    this.segStart = at;
    this.kcalStart = meter.kcal;
    this.kjStart = meter.kj;
    this.measured = 0;
    this.inTarget = 0;
  }
}

/**
 * Every block change is cued the same way, like the interval player: the
 * voice names the next block, then 3-2-1 ticks, then the change beep. The
 * line is timed to finish half a second before the first tick, so it sits
 * right before the switch instead of a long, forgettable ten seconds out.
 */
export const COUNTDOWN = 3;
const BREATH = 0.5;

/** Seconds a spoken line takes: the generated clip's own length, else an estimate. */
export function speechSeconds(text: string, clip?: number): number {
  return clip ?? 0.6 + text.split(/\s+/).length * 0.4;
}

/** Seconds before a change that the voice must start, for a line `speech` seconds long. */
export function announceLead(speech: number): number {
  return COUNTDOWN + BREATH + speech;
}

export interface RideSchedule {
  paused: boolean;
  /** Remaining blocks; endAt 0 when it ends on kcal (unknowable ahead). */
  segments: { label: string; endAt: number }[];
  /** Wall-clock cues for the background service. */
  cues: { at: number; text?: string; beep?: "tick" | "work" | "finish" }[];
}

/**
 * What the background service should do from now on, given where the ride
 * is: when each remaining timed block ends, when to announce the next one,
 * when to beep. A kcal block's end cannot be known ahead, so the schedule
 * stops there — the foreground app (or the replay on return) takes over.
 */
export function rideSchedule(
  segments: RideSegment[],
  idx: number,
  segmentStartWall: number,
  paused: boolean,
  speech: (text: string) => number = (text) => speechSeconds(text),
): RideSchedule {
  const out: RideSchedule = { paused, segments: [], cues: [] };
  if (paused) return out;
  let start = segmentStartWall;
  for (let i = idx; i < segments.length; i++) {
    const seg = segments[i];
    if (!seg) break;
    if (seg.seconds === undefined) {
      out.segments.push({ label: seg.label, endAt: 0 });
      break;
    }
    const end = start + seg.seconds * 1000;
    out.segments.push({ label: seg.label, endAt: end });
    const next = segments[i + 1];
    if (next) {
      const line = rideLine(next, false);
      out.cues.push({ at: end - Math.round(announceLead(speech(line)) * 1000), text: line });
    }
    for (let n = COUNTDOWN; n >= 1; n--) out.cues.push({ at: end - n * 1000, beep: "tick" });
    out.cues.push({ at: end, beep: next ? "work" : "finish" });
    start = end;
  }
  return out;
}

/**
 * One stretch of an adaptive ride's music: consecutive blocks at the same
 * intensity, played as one song. `n` counts the earlier stretches at this
 * intensity since the ride began, so the mixer rotates songs by it: round
 * one's seated song, round two's, and so on.
 */
export interface MusicBlock {
  level: Intensity;
  n: number;
  /** Wall-clock start. */
  at: number;
  /** Wall-clock end; null when it ends on kcal (unknowable ahead). */
  until: number | null;
}

/**
 * The adaptive music from block `idx` on: the stretch playing now and
 * every later one, as far ahead as the timed blocks reach. The mixer books
 * all of it on the audio clock at once, so songs change on time even while
 * the WebView is frozen; the plan stops at a kcal block and is rebooked
 * when it ends.
 *
 * `origin` is the wall-clock moment of ride time 0 and `segmentStart` the
 * ride time the current block began. Times are a function of the ride
 * clock alone, so a pause, a resume or a skip rebooks cleanly.
 */
export interface MusicPlan {
  origin: number;
  paused: boolean;
  blocks: MusicBlock[];
}

export function musicPlan(
  segments: RideSegment[],
  idx: number,
  origin: number,
  segmentStart: number,
  paused: boolean,
): MusicPlan {
  // Stretches of consecutive same-intensity blocks, numbered per intensity.
  const groups: { level: Intensity; n: number; from: number; to: number }[] = [];
  const count: Record<number, number> = {};
  segments.forEach((sg, i) => {
    const level = sg.intensity;
    if (level === undefined) return;
    const last = groups[groups.length - 1];
    if (last?.level === level && last.to === i - 1) {
      last.to = i;
      return;
    }
    const n = count[level] ?? 0;
    count[level] = n + 1;
    groups.push({ level, n, from: i, to: i });
  });
  const out: MusicPlan = { origin, paused, blocks: [] };
  const gi = groups.findIndex((g) => g.from <= idx && idx <= g.to);
  if (gi < 0) return out;
  // The current stretch began at its first block: back up over earlier
  // blocks of it (timed; a kcal one leaves the start at this block).
  let start = segmentStart;
  const cur = groups[gi];
  if (cur) {
    let back = 0;
    for (let i = cur.from; i < idx; i++) {
      const s = segments[i]?.seconds;
      if (s === undefined) { back = 0; break; }
      back += s;
    }
    start -= back;
  }
  let at = origin + start * 1000;
  for (let g = gi; g < groups.length; g++) {
    const grp = groups[g];
    if (!grp) break;
    let seconds = 0;
    let timed = true;
    for (let i = grp.from; i <= grp.to; i++) {
      const s = segments[i]?.seconds;
      if (s === undefined) { timed = false; break; }
      seconds += s;
    }
    out.blocks.push({ level: grp.level, n: grp.n, at, until: timed ? at + seconds * 1000 : null });
    if (!timed) break;
    at += seconds * 1000;
  }
  return out;
}
