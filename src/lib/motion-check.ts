/**
 * The rules an animation Mímir authors is held to before its exercise is
 * saved: the ones scripts/animations.test.ts holds every built-in animation
 * to (CLAUDE.md, "Writing animations"). Problems go back to the model to fix,
 * with where they are, never to the owner (Spec: MIM-8).
 *
 * The torso and every limb have fixed lengths by construction (the shared
 * skeleton solves elbows and knees after sampling), so what can go wrong in
 * data is: a target the limb cannot reach, a figure off the stage or under
 * the ground, a loop that jumps at its seam, and a joint that snaps from one
 * frame to the next.
 */
// Spec: MIM-8
import type { MotionData } from "../types";
import type { Point } from "./exercise-motion";
import { ARM, LEG, bakeFrames, distance, motionFromData, sceneOf, shoulderAt, skeleton } from "./exercise-motion";

/** Contacts stand at y = 88 and the ground line is at 90: nothing goes below it. */
const GROUND = 90;
/** How far a point may move in one millisecond before it is a snap, as the built-ins' test allows. */
const SNAP = 1.5;
const EDGE = 2;

const p = (pt: Point) => `[${pt[0].toFixed(1)}, ${pt[1].toFixed(1)}]`;

export function motionProblems(m: MotionData): string[] {
  const problems: string[] = [];
  const keys = m.keys;
  const first = keys[0];
  const last = keys[keys.length - 1];
  if (!first || !last) return ["motion.keys: at least two key poses"];

  // The timeline: from 0 to 1, in order.
  if (first.at !== 0) problems.push(`motion.keys[0].at is ${first.at}: the first key is at 0`);
  if (last.at !== 1) problems.push(`motion.keys[${keys.length - 1}].at is ${last.at}: the last key is at 1`);
  keys.forEach((k, i) => {
    const prev = keys[i - 1];
    if (prev && k.at <= prev.at) problems.push(`motion.keys[${i}].at ${k.at} is not after keys[${i - 1}].at ${prev.at}`);
  });

  // A seamless loop: the last pose is the first.
  const same = (a: number, b: number) => Math.abs(a - b) < 0.01;
  const samePoint = (a: Point, b: Point) => same(a[0], b[0]) && same(a[1], b[1]);
  if (
    !samePoint(first.hip, last.hip) || !same(first.lean, last.lean) ||
    !samePoint(first.feet[0], last.feet[0]) || !samePoint(first.feet[1], last.feet[1]) ||
    !samePoint(first.hands[0], last.hands[0]) || !samePoint(first.hands[1], last.hands[1]) ||
    !same(first.headLean ?? first.lean, last.headLean ?? last.lean) || !same(first.spine ?? 0, last.spine ?? 0) ||
    !same(first.legProjection ?? 1, last.legProjection ?? 1)
  ) {
    problems.push("motion.keys: the last key must repeat the first exactly, so the loop has no seam");
  }

  // Every key's targets are reachable: the solver's clamping is protection, not authoring.
  keys.forEach((k, i) => {
    const shoulder = shoulderAt(k.hip, k.lean);
    k.hands.forEach((h, side) => {
      const d = distance(shoulder, h);
      if (d > ARM * 2 + 0.01) problems.push(`motion.keys[${i}].hands[${side}] ${p(h)} is ${d.toFixed(1)} from the shoulder ${p(shoulder)}; an arm reaches ${ARM * 2}`);
    });
    k.feet.forEach((f, side) => {
      const d = distance(k.hip, f);
      if (d > LEG * 2 + 0.01) problems.push(`motion.keys[${i}].feet[${side}] ${p(f)} is ${d.toFixed(1)} from the hip ${p(k.hip)}; a leg reaches ${LEG * 2}`);
    });
  });
  if (problems.length > 0) return problems;

  // Every frame as drawn: on the stage, above the ground, reachable in between.
  const motion = motionFromData(m);
  const frames = bakeFrames(motion);
  const found = new Set<string>();
  const once = (key: string, message: string) => {
    if (found.has(key)) return;
    found.add(key);
    problems.push(message);
  };
  frames.forEach((scene, i) => {
    const t = (i / (frames.length - 1)).toFixed(2);
    const rig = skeleton(scene.pose);
    const points: [string, Point][] = [
      ["head", rig.head], ["shoulder", rig.shoulder], ["hip", rig.hip],
      ...rig.arms.flatMap((arm, side): [string, Point][] => [[`elbow ${side}`, arm[1]], [`hand ${side}`, arm[2]]]),
      ...rig.legs.flatMap((leg, side): [string, Point][] => [[`knee ${side}`, leg[1] ?? rig.hip], [`foot ${side}`, leg[2] ?? rig.hip]]),
    ];
    for (const [name, pt] of points) {
      if (pt[0] < EDGE || pt[0] > 100 - EDGE || pt[1] < EDGE) once(`stage ${name}`, `the ${name} leaves the stage at t=${t} ${p(pt)}: keep x and y within ${EDGE}–${100 - EDGE}`);
      if (pt[1] > GROUND + 0.01) once(`ground ${name}`, `the ${name} goes below the ground at t=${t} ${p(pt)}: contacts stand at y=88, the ground is y=${GROUND}`);
    }
    const shoulder = rig.shoulder;
    scene.pose.hands.forEach((h, side) => {
      if (distance(shoulder, h) > ARM * 2 + 0.05) once(`reach hand ${side}`, `hands[${side}] is out of reach at t=${t}: add a key where the arm can follow`);
    });
    scene.pose.feet.forEach((f, side) => {
      if (distance(scene.pose.hip, f) > LEG * 2 + 0.05) once(`reach foot ${side}`, `feet[${side}] is out of reach at t=${t}: add a key where the leg can follow`);
    });
    for (const b of scene.balls) {
      if ((b.opacity ?? 1) < 0.01) continue;
      if (b.center[0] - b.radius < 0 || b.center[0] + b.radius > 100 || b.center[1] - b.radius < 0 || b.center[1] + b.radius > 100) {
        once("ball", `a prop leaves the stage at t=${t} ${p(b.center)}`);
      }
    }
  });

  // No joint snaps between one millisecond and the next.
  const numbers = (d: string) => (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map((x) => Number.parseFloat(x));
  const steps = Math.ceil(m.dur * 1000);
  let previous = numbers(sceneOf(motion, 0).shapes.slice(0, 6).map((s) => s.d).join(" "));
  for (let step = 1; step <= steps; step++) {
    const current = numbers(sceneOf(motion, step / steps).shapes.slice(0, 6).map((s) => s.d).join(" "));
    const jump = Math.max(...current.map((v, i) => Math.abs(v - (previous[i] ?? v))));
    if (jump >= SNAP) {
      problems.push(`a limb snaps at t=${(step / steps).toFixed(3)} (moves ${jump.toFixed(1)} in a millisecond): add a key in between, or keep the bend the same way`);
      break;
    }
    previous = current;
  }
  return problems;
}
