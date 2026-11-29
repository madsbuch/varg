/**
 * A watch activity's original file, read for what the summary does not
 * say. Garmin's download (`/download-service/files/activity/{id}`) is a ZIP
 * holding one FIT file; Varg reads its per-second records (heart rate,
 * power, speed) and keeps only what it computes from them
 * (`streamMetrics`): the series itself is never stored.
 *
 * Pure apart from inflating the ZIP. It runs in fit-worker.ts, off the UI
 * thread, like every other bulk read of bytes.
 *
 * FIT: https://developer.garmin.com/fit/protocol/
 */
// Spec: FRM-3

/** One record message: wall-clock seconds (Unix) and what was measured then. */
export interface FitRecord {
  t: number;
  hr?: number;
  power?: number;
  /** m/s */
  speed?: number;
  cadence?: number;
}

/** FIT counts seconds from 1989-12-31 00:00 UTC. */
const FIT_EPOCH = 631065600;
const RECORD = 20;

interface FieldDef { num: number; size: number }
interface Def { global: number; little: boolean; fields: FieldDef[]; devSize: number }

function isFit(b: Uint8Array): boolean {
  return b.length >= 12 && b[8] === 0x2e && b[9] === 0x46 && b[10] === 0x49 && b[11] === 0x54; // ".FIT"
}

/** An unsigned field, or undefined when it holds FIT's "invalid" (all ones). */
function uint(dv: DataView, p: number, size: number, little: boolean): number | undefined {
  if (size >= 4) {
    const v = dv.getUint32(p, little);
    return v === 0xffffffff ? undefined : v;
  }
  if (size >= 2) {
    const v = dv.getUint16(p, little);
    return v === 0xffff ? undefined : v;
  }
  if (size >= 1) {
    const v = dv.getUint8(p);
    return v === 0xff ? undefined : v;
  }
  return undefined;
}

/**
 * The record messages of a FIT file, in order. Throws, with where, on a file
 * that is not FIT or ends inside a message.
 */
export function decodeFit(b: Uint8Array): FitRecord[] {
  if (!isFit(b)) throw new Error("not a FIT file");
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const headerSize = dv.getUint8(0);
  const end = Math.min(b.length, headerSize + dv.getUint32(4, true));
  const defs = new Map<number, Def>();
  const out: FitRecord[] = [];
  let last = 0; // the last full timestamp, FIT seconds
  let p = headerSize;
  const need = (n: number) => {
    if (p + n > end) throw new Error(`FIT ends inside a message at byte ${p}`);
  };

  const data = (def: Def, compressedTs: number | undefined) => {
    const size = def.fields.reduce((a, f) => a + f.size, 0) + def.devSize;
    need(size);
    let q = p;
    let ts = compressedTs;
    const rec: Omit<FitRecord, "t"> = {};
    for (const f of def.fields) {
      if (f.num === 253) {
        const v = uint(dv, q, f.size, def.little);
        if (v !== undefined) { ts = v; last = v; }
      } else if (def.global === RECORD) {
        const v = uint(dv, q, f.size, def.little);
        if (v !== undefined) {
          if (f.num === 3) rec.hr = v;
          else if (f.num === 7) rec.power = v;
          else if (f.num === 4) rec.cadence = v;
          else if (f.num === 6 && rec.speed === undefined) rec.speed = v / 1000;
          else if (f.num === 73) rec.speed = v / 1000; // enhanced_speed wins
        }
      }
      q += f.size;
    }
    p += size;
    if (def.global === RECORD && ts !== undefined) out.push({ t: ts + FIT_EPOCH, ...rec });
  };

  while (p < end) {
    need(1);
    const h = dv.getUint8(p++);
    if ((h & 0x80) !== 0) {
      // Compressed timestamp: the low five bits of the time since `last`.
      const def = defs.get((h >> 5) & 0x03);
      if (!def) throw new Error(`FIT record before its definition at byte ${p - 1}`);
      const offset = h & 0x1f;
      let ts = last - (last % 32) + offset;
      if (offset < last % 32) ts += 32;
      last = ts;
      data(def, ts);
    } else if ((h & 0x40) !== 0) {
      need(5);
      const little = dv.getUint8(p + 1) === 0;
      const global = dv.getUint16(p + 2, little);
      const n = dv.getUint8(p + 4);
      p += 5;
      need(n * 3);
      const fields: FieldDef[] = [];
      for (let i = 0; i < n; i++, p += 3) fields.push({ num: dv.getUint8(p), size: dv.getUint8(p + 1) });
      let devSize = 0;
      if ((h & 0x20) !== 0) {
        need(1);
        const m = dv.getUint8(p++);
        need(m * 3);
        for (let i = 0; i < m; i++, p += 3) devSize += dv.getUint8(p + 1);
      }
      defs.set(h & 0x0f, { global, little, fields, devSize });
    } else {
      const def = defs.get(h & 0x0f);
      if (!def) throw new Error(`FIT record before its definition at byte ${p - 1}`);
      data(def, undefined);
    }
  }
  return out;
}

async function inflateRaw(b: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([new Uint8Array(b)]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * The FIT file inside Garmin's download: the first `.fit` entry of the ZIP
 * (read from its central directory, so streamed entries work), or the bytes
 * themselves when they already are FIT.
 */
export async function fitFromDownload(b: Uint8Array): Promise<Uint8Array> {
  if (isFit(b)) return b;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("download is neither FIT nor ZIP");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  let chosen: { method: number; size: number; local: number } | undefined;
  for (let i = 0; i < count; i++) {
    if (p + 46 > b.length || dv.getUint32(p, true) !== 0x02014b50) throw new Error("ZIP directory is damaged");
    const method = dv.getUint16(p + 10, true);
    const size = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nameLen));
    if (!chosen || /\.fit$/i.test(name)) chosen = { method, size, local };
    if (/\.fit$/i.test(name)) break;
    p += 46 + nameLen + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
  }
  if (!chosen) throw new Error("ZIP is empty");
  const { local } = chosen;
  if (local + 30 > b.length || dv.getUint32(local, true) !== 0x04034b50) throw new Error("ZIP entry is damaged");
  const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
  const body = b.subarray(start, start + chosen.size);
  if (chosen.method === 0) return body;
  if (chosen.method === 8) return inflateRaw(body);
  throw new Error(`ZIP compression ${chosen.method} is not supported`);
}

/* ------------------------------ What it says ------------------------------ */

/** The first minutes are warm-up: heart rate is still climbing to the work. */
export const WARMUP_S = 300;
/** Less steady work than this says nothing about drift. */
export const MIN_ANALYSED_S = 1200;
/** A reading holds until the next, but not across a pause longer than this. */
const HOLD_S = 10;

/**
 * What the per-second records say about the aerobic engine.
 *
 * - `decoupling` (Pa:HR, or Pace:HR without power): how much output per
 *   heartbeat fell from the first half to the second, in %. Under 5 on a
 *   steady ride is a sound aerobic base; over it, heart rate drifted.
 * - `ef`, the efficiency factor: normalized power per beat (W/bpm), or
 *   metres per minute per beat without power. Rising at the same heart
 *   rate is the engine growing.
 * - `vi`, the variability index (NP / average power): near 1.0 the effort
 *   was steady, so its decoupling is meaningful.
 */
export interface StreamMetrics {
  output: "power" | "speed";
  /** Seconds analysed: after the warm-up, with heart rate and output. */
  seconds: number;
  first: { out: number; hr: number };
  second: { out: number; hr: number };
  /** Average heart rate over the analysed seconds. */
  hr: number;
  ef: number;
  decoupling: number;
  vi?: number;
}

/**
 * The records resampled to whole seconds, each reading held until the next
 * (never across a pause), then measured. Undefined when the activity has
 * too little steady work with heart rate and an output to judge.
 */
export function streamMetrics(records: FitRecord[]): StreamMetrics | undefined {
  if (records.length < 2) return undefined;
  const sorted = [...records].sort((a, b) => a.t - b.t);
  const t0 = sorted[0]?.t ?? 0;
  const tEnd = sorted[sorted.length - 1]?.t ?? 0;
  const withPower = sorted.filter((r) => r.power !== undefined).length;
  const output: "power" | "speed" = withPower >= sorted.length * 0.8 ? "power" : "speed";
  const outOf = (r: FitRecord) => (output === "power" ? r.power : r.speed === undefined ? undefined : r.speed * 60);

  const hr: (number | undefined)[] = [];
  const out: (number | undefined)[] = [];
  let k = 0;
  for (let t = t0; t <= tEnd; t++) {
    while (k + 1 < sorted.length && (sorted[k + 1]?.t ?? Infinity) <= t) k++;
    const r = sorted[k];
    const fresh = r !== undefined && t - r.t <= HOLD_S;
    hr.push(fresh ? r.hr : undefined);
    out.push(fresh ? outOf(r) : undefined);
  }

  // Normalized power: 30-second rolling average, to the 4th power, meaned, 4th root.
  const np = (from: number, to: number): number => {
    let sum = 0, n = 0, rolling = 0;
    const win: number[] = [];
    for (let i = from; i < to; i++) {
      const v = out[i] ?? 0;
      win.push(v);
      rolling += v;
      if (win.length > 30) rolling -= win.shift() ?? 0;
      if (win.length === 30) { sum += (rolling / 30) ** 4; n++; }
    }
    return n > 0 ? (sum / n) ** 0.25 : 0;
  };

  const from = Math.min(WARMUP_S, hr.length);
  const used: number[] = [];
  for (let i = from; i < hr.length; i++) {
    const h = hr[i], o = out[i];
    if (h !== undefined && h > 0 && o !== undefined && o > 0) used.push(i);
  }
  if (used.length < MIN_ANALYSED_S) return undefined;
  const mid = ((used[0] ?? 0) + (used[used.length - 1] ?? 0)) / 2;
  const half = (pick: (i: number) => boolean) => {
    let o = 0, h = 0, n = 0;
    for (const i of used) {
      if (!pick(i)) continue;
      o += out[i] ?? 0;
      h += hr[i] ?? 0;
      n++;
    }
    return n > 0 ? { out: o / n, hr: h / n } : { out: 0, hr: 0 };
  };
  const first = half((i) => i <= mid);
  const second = half((i) => i > mid);
  const all = half(() => true);
  if (first.hr <= 0 || second.hr <= 0 || all.hr <= 0) return undefined;
  const ef1 = first.out / first.hr;
  const ef2 = second.out / second.hr;
  const npAll = output === "power" ? np(from, hr.length) : 0;
  const round = (v: number, d = 1) => Math.round(v * 10 ** d) / 10 ** d;
  return {
    output,
    seconds: used.length,
    first: { out: round(first.out), hr: round(first.hr) },
    second: { out: round(second.out), hr: round(second.hr) },
    hr: round(all.hr),
    ef: round((output === "power" ? npAll : all.out) / all.hr, 2),
    decoupling: round(ef1 > 0 ? ((ef1 - ef2) / ef1) * 100 : 0),
    ...(output === "power" && all.out > 0 ? { vi: round(npAll / all.out, 2) } : {}),
  };
}

/** The download's metrics: unzip, decode, measure. */
export async function metricsFromDownload(b: Uint8Array): Promise<StreamMetrics | undefined> {
  return streamMetrics(decodeFit(await fitFromDownload(b)));
}
