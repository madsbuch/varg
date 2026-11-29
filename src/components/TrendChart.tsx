/**
 * One metric over time (FRM-9): a 2 px line with its points, or weekly
 * bars, on a recessive grid. Touch or drag to read a value: a crosshair and
 * the date and value above the plot. One series, so no legend: the sheet's
 * title names it.
 */
import { formatDateWith } from "../lib/dates";
import { useState, type PointerEvent } from "react";
import type { Point } from "../lib/progress";
import { dayLabel } from "../lib/calendar";

const W = 360, H = 190;
const PAD = { l: 34, r: 8, t: 26, b: 22 };

/** 3–5 round ticks covering [lo, hi]. */
function ticks(lo: number, hi: number): number[] {
  const span = hi - lo || Math.abs(hi) || 1;
  const raw = span / 3;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.floor(lo / step) * step; v <= hi + step * 0.001; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}

const shortDate = (d: string) => formatDateWith(new Date(`${d}T12:00:00`), "en-GB", { day: "numeric", month: "short", year: "2-digit" });

/** A point's date as what it stands for: the day, the week from its Monday, or the month. */
export function periodLabel(d: string, period: "day" | "week" | "month"): string {
  if (period === "month") return formatDateWith(new Date(`${d}T12:00:00`), "en-GB", { month: "short", year: "numeric" });
  return period === "week" ? `Week of ${dayLabel(d)}` : dayLabel(d);
}

export function TrendChart({ points, bars = false, digits, unit, baseline, period = "day" }: {
  points: readonly Point[];
  bars?: boolean;
  digits: number;
  unit: string;
  /** A dashed reference line (the owner's baseline). */
  baseline?: number | undefined;
  /** What each point stands for, for the reading above the plot. */
  period?: "day" | "week" | "month";
}) {
  const [hover, setHover] = useState<number | null>(null);
  if (points.length === 0) return <div className="trend-empty">No data in this range</div>;
  const values = points.map(([, v]) => v);
  let lo = Math.min(...values, ...(baseline !== undefined ? [baseline] : []));
  let hi = Math.max(...values, ...(baseline !== undefined ? [baseline] : []));
  if (bars) lo = Math.min(0, lo);
  if (lo === hi) { lo -= 1; hi += 1; }
  const pad = (hi - lo) * 0.08;
  if (!bars) { lo -= pad; hi += pad; }
  const tk = ticks(lo, hi).filter((t) => t >= lo && t <= hi);
  const iw = W - PAD.l - PAD.r, ih = H - PAD.t - PAD.b;
  const n = points.length;
  const x = (k: number) => PAD.l + (n === 1 ? iw / 2 : bars ? ((k + 0.5) / n) * iw : (k / (n - 1)) * iw);
  const y = (v: number) => PAD.t + ih - ((v - lo) / (hi - lo)) * ih;
  const fmt = (v: number) => `${v.toFixed(digits)}${unit ? ` ${unit}` : ""}`;

  const pick = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const vx = ((e.clientX - r.left) / r.width) * W;
    let best = 0, dist = Infinity;
    for (let k = 0; k < n; k++) { const d = Math.abs(x(k) - vx); if (d < dist) { dist = d; best = k; } }
    setHover(best);
  };

  const line = points.map(([, v], k) => `${k ? "L" : "M"}${x(k).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const bw = Math.max(1, iw / n - 2);
  const h = hover !== null ? points[hover] : undefined;
  const last = points[n - 1];
  return (
    <svg
      className="trend"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={`${n} values from ${points[0]?.[0] ?? ""} to ${last?.[0] ?? ""}`}
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); pick(e); }}
      onPointerMove={(e) => { if (e.buttons > 0 || e.pointerType === "mouse") pick(e); }}
      onPointerLeave={() => { setHover(null); }}
    >
      {tk.map((t) => (
        <g key={t}>
          <line className="trend-grid" x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} />
          <text className="trend-tick" x={PAD.l - 6} y={y(t) + 3.5} textAnchor="end">{Number.isInteger(t) ? t : t.toFixed(1)}</text>
        </g>
      ))}
      {baseline !== undefined && <line className="trend-base" x1={PAD.l} x2={W - PAD.r} y1={y(baseline)} y2={y(baseline)} />}
      {bars
        ? points.map(([d, v], k) => {
          const top = y(Math.max(0, v)), bottom = y(0);
          const hgt = Math.max(0, bottom - top);
          return <path key={d} className={`trend-bar ${hover === k ? "on" : ""}`} d={barPath(x(k) - bw / 2, top, bw, hgt)} />;
        })
        : <>
          <path className="trend-line" d={line} />
          {n <= 60 && points.map(([d, v], k) => <circle key={d} className="trend-dot" cx={x(k)} cy={y(v)} r={hover === k ? 5 : 4} />)}
        </>}
      {h && hover !== null && (
        <>
          <line className="trend-cross" x1={x(hover)} x2={x(hover)} y1={PAD.t} y2={PAD.t + ih} />
          {!bars && <circle className="trend-dot on" cx={x(hover)} cy={y(h[1])} r={5} />}
        </>
      )}
      <text className="trend-read" x={PAD.l} y={14}>
        {h ? `${periodLabel(h[0], period)} · ${fmt(h[1])}` : last ? `${periodLabel(last[0], period)} · ${fmt(last[1])}` : ""}
      </text>
      <text className="trend-tick" x={PAD.l} y={H - 6}>{shortDate(points[0]?.[0] ?? "")}</text>
      <text className="trend-tick" x={W - PAD.r} y={H - 6} textAnchor="end">{shortDate(last?.[0] ?? "")}</text>
    </svg>
  );
}

/** A bar with its top corners rounded (2 px), anchored flat on the baseline. */
function barPath(x: number, y: number, w: number, h: number): string {
  const r = Math.min(2, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}
