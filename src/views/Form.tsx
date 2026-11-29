/**
 * The Saga's Form: the owner's measured state (form.ts), in numbers.
 * Readiness against the owner's own baseline, the engine, recovery, load
 * and body. Labels and numbers only; what each means is in form.ts and in
 * Mímir's manual. What Garmin did not deliver is named in red, never
 * left as a quiet blank (.spec/form.json).
 */
// Spec: FRM-7
import { useMemo, useState } from "react";
import { useApp } from "../lib/app-context";
import { useGarmin, loadGarminKey } from "../lib/garmin";
import { currentForm, formProblems, progressInput } from "../lib/form-now";
import { bucket, liftSeries, metricDef, seriesOf, since, summarize, type MetricId, type Point } from "../lib/progress";
import { addDays, dayOf } from "../lib/calendar";
import { Segmented, Sheet } from "../components/ui";
import { periodLabel, TrendChart } from "../components/TrendChart";
import { markers, type Marker } from "../lib/documents";
import { DECOUPLING_OK, type Baseline, type EffortPoint } from "../lib/form";
import { openSettings } from "../lib/nav";
import { formatSeconds } from "../lib/units";
import { dayLabel } from "../lib/calendar";

/** The last 30 days as a line; gaps (days off the wrist) are skipped. */
function Spark({ series, baseline }: { series: [string, number][]; baseline?: number | undefined }) {
  if (series.length < 2) return null;
  const W = 120, H = 28;
  const values = series.map(([, v]) => v);
  const lo = Math.min(...values, baseline ?? Infinity);
  const hi = Math.max(...values, baseline ?? -Infinity);
  const x = (k: number) => (k / (series.length - 1)) * W;
  const y = (v: number) => H - 2 - ((v - lo) / Math.max(1e-9, hi - lo)) * (H - 4);
  const d = series.map(([, v], k) => `${k ? "L" : "M"}${x(k).toFixed(1)},${y(v).toFixed(1)}`).join("");
  return (
    <svg className="form-spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden>
      {baseline !== undefined && <line x1="0" x2={W} y1={y(baseline)} y2={y(baseline)} className="form-spark-base" />}
      <path d={d} />
    </svg>
  );
}

const signed = (v: number, digits = 0) => `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(digits)}`;

function Tile({ label, value, unit, sub, warn, spark, onOpen }: {
  label: string;
  value: string | number | undefined;
  unit?: string;
  sub?: string | undefined;
  warn?: boolean;
  spark?: Baseline;
  /** Opens the metric's whole history. */
  onOpen?: () => void;
}) {
  const body = (
    <>
      <div className="form-tile-label">{label}</div>
      <div className="form-tile-value">
        {value ?? "—"}
        {value !== undefined && unit && <span className="form-tile-unit">{unit}</span>}
      </div>
      {sub !== undefined && <div className="form-tile-sub">{sub}</div>}
      {spark && <Spark series={spark.series} baseline={spark.baseline} />}
    </>
  );
  return onOpen
    ? <button className={`form-tile open ${warn ? "warn" : ""}`} onClick={onOpen} aria-label={`${label} · history`}>{body}</button>
    : <div className={`form-tile ${warn ? "warn" : ""}`}>{body}</div>;
}

type Range = "3m" | "1y" | "all";

/**
 * A metric's whole history (FRM-9): the chart, where the range started
 * and ended, its change, and the values as a list. Long ranges are shown
 * as weekly or monthly means, so a year of days reads as a trend.
 */
// Spec: FRM-9
function HistorySheet({ title, points, bars, digits, unit, better, best, baseline, onClose }: {
  title: string;
  points: readonly Point[];
  bars: boolean;
  digits: number;
  unit: string;
  better: "up" | "down" | "none";
  /** Group by the best of each week or month (power), not the mean. */
  best?: boolean;
  baseline?: number | undefined;
  onClose: () => void;
}) {
  const [range, setRange] = useState<Range>("1y");
  const [today] = useState(() => dayOf(Date.now()));
  const from = range === "3m" ? addDays(today, -91) : range === "1y" ? addDays(today, -365) : "";
  const raw = since(points, from);
  const agg = bars ? "mean" : best ? "max" : "mean";
  // Up to 70 values as they are; a year of them by week; longer by month.
  const span = raw.length > 1 ? (Date.parse(raw[raw.length - 1]?.[0] ?? "") - Date.parse(raw[0]?.[0] ?? "")) / 864e5 : 0;
  const period: "day" | "week" | "month" = raw.length <= 70 || bars ? "day" : span <= 400 ? "week" : "month";
  const shown = period === "day" ? raw : bucket(raw, period, agg);
  const now = raw[raw.length - 1];
  const sum = summarize(shown);
  const fmt = (v: number) => `${v.toFixed(digits)}${unit ? ` ${unit}` : ""}`;
  const verdict = sum.change === undefined || better === "none" || Math.abs(sum.change) < 10 ** -digits
    ? ""
    : (better === "up") === (sum.change > 0) ? " ▲" : " ▼";
  return (
    <Sheet title={title} onClose={onClose}>
      <Segmented<Range>
        value={range}
        options={[{ value: "3m", label: "3 M" }, { value: "1y", label: "1 Y" }, { value: "all", label: "All" }]}
        onChange={setRange}
      />
      <div className="history-facts">
        <div><span>Latest</span><strong>{now ? fmt(now[1]) : "—"}</strong></div>
        <div><span>Change</span><strong>{sum.change !== undefined ? `${signed(sum.change, digits)}${verdict}` : "—"}</strong></div>
        <div><span>Range</span><strong>{sum.min !== undefined && sum.max !== undefined ? `${sum.min.toFixed(digits)}–${sum.max.toFixed(digits)}` : "—"}</strong></div>
      </div>
      <TrendChart points={shown} bars={bars} digits={digits} unit={unit} baseline={baseline} period={bars ? "week" : period} />
      <div className="history-note">
        {points.length === 0 ? "Nothing recorded yet" : `${raw.length} values${period !== "day" ? ` · ${period === "month" ? "monthly" : "weekly"} ${agg === "max" ? "best" : "mean"}` : ""} · since ${new Date(`${points[0]?.[0] ?? ""}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`}
      </div>
      {shown.length > 0 && (
        <details className="history-table">
          <summary>Values</summary>
          <table>
            <tbody>
              {[...shown].reverse().slice(0, 60).map(([d, v]) => (
                <tr key={d}><td>{periodLabel(d, bars ? "week" : period)}</td><td>{fmt(v)}</td></tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </Sheet>
  );
}

const vsBase = (b: Baseline, unit = "", digits = 0) =>
  b.delta !== undefined && b.baseline !== undefined ? `${signed(b.delta, digits)}${unit} vs ${b.baseline}` : b.baseline !== undefined ? `base ${b.baseline}` : undefined;

const DURATION: Readonly<Record<number, string>> = { 5: "5 s", 60: "1 min", 300: "5 min", 1200: "20 min", 3600: "60 min" };

function EffortRow({ e }: { e: EffortPoint }) {
  const unit = e.output === "power" ? "W" : "m/min";
  return (
    <div className="form-effort">
      <div className="form-effort-main">
        <div className="form-effort-name">{e.name}</div>
        <div className="form-effort-sub">
          {dayLabel(e.date)} · {e.minutes} min · {Math.round(e.out)} {unit} @ {Math.round(e.hr)} bpm{e.vi !== undefined ? ` · VI ${e.vi}` : ""}
        </div>
      </div>
      <div className="form-effort-nums">
        <span className={e.steady && e.decoupling > DECOUPLING_OK ? "form-drift" : ""}>{signed(e.decoupling, 1)}%</span>
        <span className="form-effort-ef">EF {e.ef.toFixed(2)}</span>
      </div>
    </div>
  );
}

type Open = { kind: "metric"; id: MetricId } | { kind: "lift"; exerciseId: string } | { kind: "marker"; key: string };

/** Decimals a printed value carries ("5.40" → 2), for its chart. */
const decimals = (v: string) => { const m = /[.,](\d+)/.exec(v); return m?.[1]?.length ?? 0; };
const markerKey = (m: Marker) => `${m.name.toLowerCase()}|${m.unit.toLowerCase()}`;
const outOfRange = (m: Marker) => m.flag === "low" || m.flag === "high";

export default function Form() {
  const { data } = useApp();
  const garmin = useGarmin();
  const hasKey = loadGarminKey() !== "";
  const f = useMemo(() => currentForm(data, garmin), [data, garmin]);
  const input = useMemo(() => progressInput(data, garmin), [data, garmin]);
  const lifts = useMemo(() => liftSeries(input), [input]);
  // Spec: DOC-6
  const blood = useMemo(() => {
    const rank = (m: Marker) => (outOfRange(m) ? 0 : 1);
    return markers(data.documents)
      .filter((m) => outOfRange(m) || m.points.length >= 2)
      .sort((a, b) => rank(a) - rank(b) || b.points.length - a.points.length || a.name.localeCompare(b.name))
      .slice(0, 12);
  }, [data.documents]);
  const [open, setOpen] = useState<Open | null>(null);
  const problems = formProblems(garmin);
  const show = (id: MetricId) => () => { setOpen({ kind: "metric", id }); };
  const hours = useMemo(() => seriesOf("hours", input), [input]);

  const r = f.readiness;
  const e = f.engine;
  const sheet = (() => {
    if (!open) return null;
    if (open.kind === "marker") {
      const m = blood.find((x) => markerKey(x) === open.key);
      if (!m) return null;
      return (
        <HistorySheet
          title={m.name}
          points={m.points}
          bars={false}
          digits={decimals(m.latest)}
          unit={m.unit}
          better="none"
          onClose={() => { setOpen(null); }}
        />
      );
    }
    if (open.kind === "lift") {
      const l = lifts.find((x) => x.exerciseId === open.exerciseId);
      if (!l) return null;
      return (
        <HistorySheet
          title={`${l.name} · ${l.kind === "e1rm" ? "est. 1RM" : "best set"}`}
          points={l.points}
          bars={false}
          digits={l.kind === "e1rm" ? 1 : 0}
          unit={l.kind === "e1rm" ? "kg" : "reps"}
          better="up"
          best
          onClose={() => { setOpen(null); }}
        />
      );
    }
    const m = metricDef(open.id);
    return (
      <HistorySheet
        title={m.label}
        points={seriesOf(open.id, input)}
        bars={m.gather === "weekly"}
        digits={m.digits}
        unit={m.unit}
        better={m.better}
        best={open.id === "best20" || open.id === "ftp"}
        baseline={open.id === "restingHr" ? r.restingHr.baseline : open.id === "hrv" ? r.hrv.balancedLow : undefined}
        onClose={() => { setOpen(null); }}
      />
    );
  })();

  if (!hasKey && garmin.days.length === 0 && lifts.length === 0 && blood.length === 0) {
    return (
      <div className="empty">
        <div style={{ fontWeight: 700, color: "var(--text)" }}>Garmin not connected</div>
        <button className="btn sm" style={{ width: "auto", marginTop: 12 }} onClick={() => { openSettings("garmin"); }}>Connect Garmin</button>
      </div>
    );
  }

  const steady = [...e.rides, ...e.runs].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8);
  const maxLoad = Math.max(1, ...f.load.daily.map(([, v]) => v));
  const lastStrap = f.recovery.strap[0];
  const lastWatch = f.recovery.watch[0];

  return (
    <div className="form">
      {garmin.syncing && f.lastSync === undefined && <div className="muted">Reading a year from Garmin…</div>}
      {problems.map((p) => <div key={p} className="form-problem">{p}</div>)}
      {r.flags.length > 0 && (
        <div className="form-flags">
          {r.flags.map((fl) => <span key={fl} className="form-flag">{fl}</span>)}
        </div>
      )}

      <div className="section-label">Readiness · {dayLabel(f.asOf)}</div>
      <div className="form-grid">
        <Tile onOpen={show("restingHr")} label="Resting HR" value={r.restingHr.now} unit="bpm" sub={vsBase(r.restingHr)} warn={r.flags.some((x) => x.startsWith("RHR"))} spark={r.restingHr} />
        <Tile
          onOpen={show("hrv")}
          label="HRV"
          value={r.hrv.now}
          unit="ms"
          sub={r.hrv.balancedLow !== undefined && r.hrv.balancedHigh !== undefined ? `band ${r.hrv.balancedLow}–${r.hrv.balancedHigh}` : vsBase(r.hrv)}
          warn={r.flags.some((x) => x.startsWith("HRV"))}
          spark={{ ...r.hrv, baseline: r.hrv.balancedLow ?? r.hrv.baseline }}
        />
        <Tile
          onOpen={show("sleepScore")}
          label="Sleep"
          value={r.sleep.now}
          sub={[r.sleep.hours !== undefined ? `${r.sleep.hours} h` : "", r.sleep.avg7Hours !== undefined ? `7 d ${r.sleep.avg7Hours} h` : ""].filter((x) => x !== "").join(" · ") || undefined}
          warn={r.flags.some((x) => x.startsWith("Sleep"))}
          spark={r.sleep}
        />
        <Tile onOpen={show("sleepHr")} label="Sleeping HR" value={r.sleepHr.now} unit="bpm" sub={vsBase(r.sleepHr)} spark={r.sleepHr} />
        <Tile onOpen={show("stress")} label="Stress" value={r.stress.now} sub={vsBase(r.stress)} spark={r.stress} />
        <Tile label="Body Battery" value={r.bodyBatteryAtWake} sub="at wake" />
      </div>

      <div className="section-label">Engine</div>
      <div className="form-grid">
        <Tile
          onOpen={show("vo2max")}
          label="VO2max"
          value={e.vo2max.now}
          sub={e.vo2max.change90 !== undefined ? `${signed(e.vo2max.change90, 1)} in 90 d` : undefined}
          spark={e.vo2max}
        />
        <Tile
          onOpen={show("vo2maxCycling")}
          label="VO2max bike"
          value={e.vo2maxCycling.now}
          sub={e.vo2maxCycling.change90 !== undefined ? `${signed(e.vo2maxCycling.change90, 1)} in 90 d` : undefined}
          spark={e.vo2maxCycling}
        />
        <Tile
          onOpen={show("ftp")}
          label="FTP"
          value={e.ftp}
          unit="W"
          sub={[e.wPerKg !== undefined ? `${e.wPerKg} W/kg` : "", e.ftpEstimate !== undefined ? `est ${e.ftpEstimate}` : ""].filter((x) => x !== "").join(" · ") || undefined}
        />
        <Tile
          onOpen={show("rideEf")}
          label="Ride EF"
          value={e.rideEf?.recent}
          unit="W/bpm"
          sub={e.rideEf ? `${signed(e.rideEf.change, 1)}% vs ${e.rideEf.before}` : "too few steady rides"}
        />
        <Tile
          onOpen={show("runEf")}
          label="Run EF"
          value={e.runEf?.recent}
          sub={e.runEf ? `${signed(e.runEf.change, 1)}% vs ${e.runEf.before}` : "too few steady runs"}
        />
        <Tile
          onOpen={show("decoupling")}
          label="Decoupling"
          value={steady.find((x) => x.steady)?.decoupling}
          unit="%"
          sub={steady.find((x) => x.steady)?.name ?? "no steady effort yet"}
        />
      </div>

      {e.curve.some((c) => c.year !== undefined) && (
        <>
          <div className="section-label">Power · 42 d / year</div>
          <button className="form-curve" onClick={show("best20")} aria-label="Best 20 minutes · history">
            {e.curve.map((c) => (
              <div key={c.seconds}>
                <div className="form-curve-d">{DURATION[c.seconds] ?? formatSeconds(c.seconds)}</div>
                <div className="form-curve-w">{c.recent ?? "—"}</div>
                <div className="form-curve-y">{c.year ?? "—"}</div>
              </div>
            ))}
          </button>
        </>
      )}

      <div className="section-label">Decoupling · steady efforts</div>
      {steady.length === 0
        ? <div className="muted form-none">No long effort read yet</div>
        : <div className="card form-efforts">{steady.map((x) => <EffortRow key={`${x.date}${x.name}`} e={x} />)}</div>}

      <div className="section-label">Recovery</div>
      <div className="form-grid">
        <Tile
          onOpen={show("hrr")}
          label="HRR 60 s"
          value={lastStrap?.drop}
          unit="bpm"
          sub={lastStrap ? `${dayLabel(lastStrap.date)} · 28 d avg ${f.recovery.avgDrop ?? "—"}` : "strap · after a workout"}
        />
        <Tile onOpen={show("watchRecovery")} label="Watch recovery" value={lastWatch?.recoveryHr} unit="bpm" sub={lastWatch ? `${dayLabel(lastWatch.date)} · ${lastWatch.name}` : undefined} />
      </div>

      <div className="section-label">Load</div>
      <div className="form-grid">
        <Tile onOpen={show("load")} label="7 days" value={f.load.acute} sub={`week avg ${f.load.chronic}`} />
        <Tile
          onOpen={show("hours")}
          label="Training"
          value={hours.length > 0 ? (hours[hours.length - 1]?.[1] ?? 0).toFixed(1) : undefined}
          unit="h"
          sub="this week"
        />
        <Tile onOpen={show("intensity")} label="Intensity" value={f.load.intensityMinutes} unit="min" sub="7 days" />
        <Tile label="Ratio" value={f.load.ratio} warn={r.flags.some((x) => x.startsWith("Load"))} sub="7 d vs 28 d" />
      </div>
      <div className="form-bars" aria-label="Training load, last 14 days">
        {f.load.daily.map(([d, v]) => (
          <div key={d} className="form-bar" title={`${d} · ${v}`}>
            <span style={{ height: `${(v / maxLoad) * 100}%` }} />
          </div>
        ))}
      </div>
      {f.load.focus.length > 0 && (
        <div className="form-focus">{f.load.focus.map(([l, n]) => <span key={l} className="chip">{l.toLowerCase().replace(/_/g, " ")} {n}</span>)}</div>
      )}

      <div className="section-label">Body</div>
      <div className="form-grid">
        <Tile
          onOpen={show("weight")}
          label="Weight"
          value={f.body.weight.now}
          unit="kg"
          sub={f.body.weight.change30 !== undefined ? `${signed(f.body.weight.change30, 1)} in 30 d` : undefined}
          spark={f.body.weight}
        />
        <Tile
          label="Fitness Age"
          value={f.body.fitnessAge?.fitnessAge}
          sub={f.body.fitnessAge?.achievable !== undefined ? `achievable ${f.body.fitnessAge.achievable}` : undefined}
        />
        {f.body.bodyFat !== undefined && <Tile onOpen={show("bodyFat")} label="Body fat" value={f.body.bodyFat} unit="%" />}
      </div>

      {blood.length > 0 && (
        <>
          <div className="section-label">Blood · from documents</div>
          <div className="form-grid">
            {blood.map((m) => (
              <Tile
                key={markerKey(m)}
                {...(m.points.length > 0 ? { onOpen: () => { setOpen({ kind: "marker", key: markerKey(m) }); } } : {})}
                label={m.name}
                value={m.latest}
                unit={m.unit}
                warn={outOfRange(m)}
                sub={`${dayLabel(m.latestDay)}${m.reference !== "" ? ` · ref ${m.reference}` : ""}`}
              />
            ))}
          </div>
        </>
      )}

      {lifts.length > 0 && (
        <>
          <div className="section-label">Lifts · est. 1RM</div>
          <div className="form-grid">
            {lifts.slice(0, 12).map((l) => {
              const last = l.points[l.points.length - 1];
              const back = [...l.points].reverse().find(([d]) => d <= addDays(f.asOf, -90));
              return (
                <Tile
                  key={l.exerciseId}
                  onOpen={() => { setOpen({ kind: "lift", exerciseId: l.exerciseId }); }}
                  label={l.name}
                  value={last ? (l.kind === "e1rm" ? last[1].toFixed(1) : last[1]) : undefined}
                  unit={l.kind === "e1rm" ? "kg" : "reps"}
                  sub={last ? `${dayLabel(last[0])}${back ? ` · ${signed(last[1] - back[1], l.kind === "e1rm" ? 1 : 0)} in 90 d` : ""}` : undefined}
                />
              );
            })}
          </div>
        </>
      )}
      {sheet}
    </div>
  );
}
