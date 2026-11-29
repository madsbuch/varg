/**
 * Infinite scroll: a long list renders a page of rows, and the next page
 * as its end comes within reach. Drawing (and later tearing down) every row
 * of a long list at once is what made the Saga's Log, the Lore and the
 * screens after them slow: thousands of rows for a screen that shows ten.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

/** Rows drawn first, and added each time the end comes near. */
export const PAGE_ROWS = 30;
/** How far below the screen the end starts the next page, px. */
const AHEAD = "1200px";

/**
 * How many of `total` rows to draw, and the sentinel to put after them.
 * `reset` (a filter, a search) starts over at the first page.
 */
export function useIncremental(total: number, reset: unknown = null, step = PAGE_ROWS): { shown: number; sentinel: ReactNode } {
  const [count, setCount] = useState(step);
  const [lastReset, setLastReset] = useState(reset);
  if (!Object.is(lastReset, reset)) {
    // A new list: back to the first page (set during render, React's pattern for derived state).
    setLastReset(reset);
    setCount(step);
  }
  const shown = Math.min(count, total);
  const more = useCallback(() => { setCount((c) => c + step); }, [step]);
  return { shown, sentinel: shown < total ? <Sentinel key={shown} onNear={more} /> : null };
}

/** An empty marker at the end of what is drawn; near the screen, it asks for more. */
function Sentinel({ onNear }: { onNear: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver((seen) => {
      if (seen.some((e) => e.isIntersecting)) onNear();
    // Ahead in both directions: a list grows down (the Log) or up (a chat's earlier messages).
    }, { rootMargin: `${AHEAD} 0px ${AHEAD} 0px` });
    io.observe(el);
    return () => { io.disconnect(); };
  }, [onNear]);
  return <div ref={ref} className="incremental-sentinel" aria-hidden />;
}

/**
 * An exercise's thumbnail, animated only once it comes near the screen:
 * the row is there at once, its animation is solved when it will be seen.
 */
export function LazyThumb({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || near) return;
    const io = new IntersectionObserver((seen) => {
      if (seen.some((e) => e.isIntersecting)) setNear(true);
    }, { rootMargin: "200px 0px 200px 0px" });
    io.observe(el);
    return () => { io.disconnect(); };
  }, [near]);
  return <div ref={ref} className="anim-thumb">{near ? children : null}</div>;
}
