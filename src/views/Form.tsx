/**
 * The Saga's Form: the owner's measured state (form.ts), in numbers.
 * Readiness against the owner's own baseline, the engine, recovery, load
 * and body. Labels and numbers only; what each means is in form.ts and in
 * Mímir's manual. What Garmin did not deliver is named in red, never
 * left as a quiet blank (.spec/form.json).
 */
// Spec: FRM-7
import { useMemo } from "react";
import { useApp } from "../lib/app-context";
import { useGarmin, loadGarminKey } from "../lib/garmin";
import { currentForm, formProblems } from "../lib/form-now";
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

function Tile({ label, value, unit, sub, warn, spark }: {
  label: string;
  value: string | number | undefined;
  unit?: string;
  sub?: string | undefined;
  warn?: boolean;
  spark?: Baseline;
}) {
  return (
    <div className={`form-tile ${warn ? "warn" : ""}`}>
      <div className="form-tile-label">{label}</div>
      <div className="form-tile-value">
        {value ?? "—"}
        {value !== undefined && unit && <span className="form-tile-unit">{unit}</span>}
      </div>
      {sub !== undefined && <div className="form-tile-sub">{sub}</div>}
      {spark && <Spark series={spark.series} baseline={spark.baseline} />}
    </div>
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

export default function Form() {
  const { data } = useApp();
  const garmin = useGarmin();
  const hasKey = loadGarminKey() !== "";
  const f = useMemo(() => currentForm(data, garmin), [data, garmin]);
  const problems = formProblems(garmin);

  if (!hasKey && garmin.days.length === 0) {
    return (
      <div className="empty">
        <div style={{ fontWeight: 700, color: "var(--text)" }}>Garmin not connected</div>
        <button className="btn sm" style={{ width: "auto", marginTop: 12 }} onClick={() => { openSettings("garmin"); }}>Connect Garmin</button>
      </div>
    );
  }

  const r = f.readiness;
  const e = f.engine;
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
        <Tile label="Resting HR" value={r.restingHr.now} unit="bpm" sub={vsBase(r.restingHr)} warn={r.flags.some((x) => x.startsWith("RHR"))} spark={r.restingHr} />
        <Tile
          label="HRV"
          value={r.hrv.now}
          unit="ms"
          sub={r.hrv.balancedLow !== undefined && r.hrv.balancedHigh !== undefined ? `band ${r.hrv.balancedLow}–${r.hrv.balancedHigh}` : vsBase(r.hrv)}
          warn={r.flags.some((x) => x.startsWith("HRV"))}
          spark={{ ...r.hrv, baseline: r.hrv.balancedLow ?? r.hrv.baseline }}
        />
        <Tile
          label="Sleep"
          value={r.sleep.now}
          sub={[r.sleep.hours !== undefined ? `${r.sleep.hours} h` : "", r.sleep.avg7Hours !== undefined ? `7 d ${r.sleep.avg7Hours} h` : ""].filter((x) => x !== "").join(" · ") || undefined}
          warn={r.flags.some((x) => x.startsWith("Sleep"))}
          spark={r.sleep}
        />
        <Tile label="Sleeping HR" value={r.sleepHr.now} unit="bpm" sub={vsBase(r.sleepHr)} spark={r.sleepHr} />
        <Tile label="Stress" value={r.stress.now} sub={vsBase(r.stress)} spark={r.stress} />
        <Tile label="Body Battery" value={r.bodyBatteryAtWake} sub="at wake" />
      </div>

      <div className="section-label">Engine</div>
      <div className="form-grid">
        <Tile
          label="VO2max"
          value={e.vo2max.now}
          sub={e.vo2max.change90 !== undefined ? `${signed(e.vo2max.change90, 1)} in 90 d` : undefined}
          spark={e.vo2max}
        />
        <Tile
          label="VO2max bike"
          value={e.vo2maxCycling.now}
          sub={e.vo2maxCycling.change90 !== undefined ? `${signed(e.vo2maxCycling.change90, 1)} in 90 d` : undefined}
          spark={e.vo2maxCycling}
        />
        <Tile
          label="FTP"
          value={e.ftp}
          unit="W"
          sub={[e.wPerKg !== undefined ? `${e.wPerKg} W/kg` : "", e.ftpEstimate !== undefined ? `est ${e.ftpEstimate}` : ""].filter((x) => x !== "").join(" · ") || undefined}
        />
        <Tile
          label="Ride EF"
          value={e.rideEf?.recent}
          unit="W/bpm"
          sub={e.rideEf ? `${signed(e.rideEf.change, 1)}% vs ${e.rideEf.before}` : "too few steady rides"}
        />
      </div>

      {e.curve.some((c) => c.year !== undefined) && (
        <>
          <div className="section-label">Power · 42 d / year</div>
          <div className="form-curve">
            {e.curve.map((c) => (
              <div key={c.seconds}>
                <div className="form-curve-d">{DURATION[c.seconds] ?? formatSeconds(c.seconds)}</div>
                <div className="form-curve-w">{c.recent ?? "—"}</div>
                <div className="form-curve-y">{c.year ?? "—"}</div>
              </div>
            ))}
          </div>
        </>
      )}

      <div className="section-label">Decoupling · steady efforts</div>
      {steady.length === 0
        ? <div className="muted form-none">No long effort read yet</div>
        : <div className="card form-efforts">{steady.map((x) => <EffortRow key={`${x.date}${x.name}`} e={x} />)}</div>}

      <div className="section-label">Recovery</div>
      <div className="form-grid">
        <Tile
          label="HRR 60 s"
          value={lastStrap?.drop}
          unit="bpm"
          sub={lastStrap ? `${dayLabel(lastStrap.date)} · 28 d avg ${f.recovery.avgDrop ?? "—"}` : "strap · after a workout"}
        />
        <Tile label="Watch recovery" value={lastWatch?.recoveryHr} unit="bpm" sub={lastWatch ? `${dayLabel(lastWatch.date)} · ${lastWatch.name}` : undefined} />
      </div>

      <div className="section-label">Load</div>
      <div className="form-grid">
        <Tile label="7 days" value={f.load.acute} sub={`week avg ${f.load.chronic}`} />
        <Tile label="Ratio" value={f.load.ratio} warn={r.flags.some((x) => x.startsWith("Load"))} sub={`${f.load.intensityMinutes} intensity min`} />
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
      </div>
    </div>
  );
}
