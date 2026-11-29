import { describe, expect, test } from "bun:test";
import { bakeMotion, distance, MOTIONS, sampleScene, skeleton, solveLimb } from "../src/lib/exercise-motion";
import type { AnimKey, Point } from "../src/lib/exercise-motion";
import { seedExercises, EX } from "../src/lib/seed";
import { libraryFor } from "../src/lib/library";
import { must } from "./must";

const keys: AnimKey[] = Object.keys(MOTIONS).filter((k): k is AnimKey => Object.prototype.hasOwnProperty.call(MOTIONS, k));
const numbers = (d: string) => (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map((x) => Number.parseFloat(x));
const near = (a: Point, b: Point, tolerance = 0.001) => { expect(distance(a, b)).toBeLessThan(tolerance); };

describe("exercise motion geometry", () => {
  for (const key of keys) {
    test(`${key}: connected fixed-length limbs, reachable targets, seamless SVG tracks`, () => {
      const frames = bakeMotion(key);
      const first = must(frames[0]);
      const last = must(frames.at(-1));
      for (const [i, scene] of frames.entries()) {
        const rig = skeleton(scene.pose);
        for (let side = 0; side < 2; side++) {
          const arm = must(rig.arms[side]);
          expect(distance(arm[0], arm[1])).toBeCloseTo(12, 5);
          expect(distance(arm[1], arm[2])).toBeCloseTo(12, 5);
          near(arm[0], rig.shoulder);
          near(arm[2], must(scene.pose.hands[side]));
          // 90/90 is projected into the floor plane; check physical lengths
          // before the camera foreshortens depth.
          const leg = solveLimb(scene.pose.hip, must(scene.pose.feet[side]), 17, must(scene.pose.knees[side]));
          expect(distance(leg[0], leg[1])).toBeCloseTo(17, 5);
          expect(distance(leg[1], leg[2])).toBeCloseTo(17, 5);
          near(leg[2], must(scene.pose.feet[side]));
        }
        expect(distance(rig.hip, rig.shoulder)).toBeCloseTo(23, 5);
        expect(scene.shapes.length).toBe(first.shapes.length);
        expect(scene.balls.length).toBe(first.balls.length);
        scene.shapes.forEach((part, j) => {
          expect(part.d.replace(/[-\d.]+/g, "")).toBe(must(first.shapes[j]).d.replace(/[-\d.]+/g, ""));
          expect(numbers(part.d).every(Number.isFinite)).toBe(true);
          expect(part.opacity ?? 1).toBeGreaterThanOrEqual(0);
          expect(part.opacity ?? 1).toBeLessThanOrEqual(1);
        });
        for (const point of [...rig.arms.flat(), ...rig.legs.flat(), rig.head]) {
          expect(point[0]).toBeGreaterThanOrEqual(2);
          expect(point[0]).toBeLessThanOrEqual(98);
          expect(point[1]).toBeGreaterThanOrEqual(2);
          expect(point[1]).toBeLessThanOrEqual(98);
        }
        for (const b of scene.balls) {
          if ((b.opacity ?? 1) < 0.01) continue;
          expect(b.center[0] - b.radius).toBeGreaterThanOrEqual(0);
          expect(b.center[0] + b.radius).toBeLessThanOrEqual(100);
          expect(b.center[1] - b.radius).toBeGreaterThanOrEqual(0);
          expect(b.center[1] + b.radius).toBeLessThanOrEqual(100);
        }
        if (i === frames.length - 1) {
          first.shapes.forEach((p, j) => {
            numbers(p.d).forEach((v, n) => { expect(Math.abs(v - must(numbers(must(last.shapes[j]).d)[n]))).toBeLessThan(0.01); });
          });
          first.balls.forEach((b, j) => { near(b.center, must(last.balls[j]).center, 0.01); });
        }
      }
    });
    test(`${key}: no elbow or knee branch flips between keyframes`, () => {
      let previous = numbers(sampleScene(key, 0).shapes.slice(0, 6).map(p => p.d).join(" "));
      const steps = Math.ceil(MOTIONS[key].dur * 1000); // one millisecond, even for the five-stage shuttle
      for (let step = 1; step <= steps; step++) {
        const current = numbers(sampleScene(key, step / steps).shapes.slice(0, 6).map(p => p.d).join(" "));
        expect(Math.max(...current.map((v, i) => Math.abs(v - must(previous[i]))))).toBeLessThan(1.5);
        previous = current;
      }
    });
  }

  test("push-ups and Down Dog/Cobra keep contacts planted and legs straight", () => {
    for (const key of ["pushup", "downDogCobra"] as const) {
      const start = skeleton(sampleScene(key, 0).pose);
      for (let i = 0; i <= 100; i++) {
        const rig = skeleton(sampleScene(key, i / 100).pose);
        near(rig.arms[1][2], start.arms[1][2]);
        near(must(must(rig.legs[1])[2]), must(must(start.legs[1])[2]));
        expect(distance(rig.hip, must(must(rig.legs[1])[2]))).toBeCloseTo(34, 4);
      }
    }
  });

  test("kneeling mobility keeps the rear knee grounded", () => {
    for (const key of ["ankleRock", "hipFlexorStretch"] as const) {
      for (let i = 0; i <= 100; i++) {
        const knee = must(must(skeleton(sampleScene(key, i / 100).pose).legs[0])[1]);
        expect(knee[1]).toBeGreaterThan(87.5);
        expect(knee[1]).toBeLessThanOrEqual(88.001);
      }
    }
  });

  test("burpee includes chest-down and airborne phases", () => {
    expect(skeleton(sampleScene("burpee", 0.39).pose).shoulder[1]).toBeGreaterThan(80);
    expect(must(must(skeleton(sampleScene("burpee", 0.87).pose).legs[1])[2])[1]).toBeLessThan(80);
    expect(skeleton(sampleScene("burpee", 0.87).pose).arms[1][2][1]).toBeLessThan(10);
  });

  test("box step-up keeps its leading foot fixed on the box", () => {
    for (let i = 0; i <= 100; i++) near(must(must(skeleton(sampleScene("boxStepUp", i / 100).pose).legs[1])[2]), [69, 68]);
  });

  test("box jump steps off the edge instead of passing through the box", () => {
    for (let i = 0; i <= 500; i++) {
      for (const leg of skeleton(sampleScene("jump", i / 500).pose).legs) {
        const foot = must(leg[2]);
        if (foot[0] > 62.001 && foot[0] < 88) expect(foot[1]).toBeLessThanOrEqual(68.001);
      }
    }
  });

  test("native interpolation between baked frames preserves apparent limb length", () => {
    for (const key of keys) {
      const frames = bakeMotion(key);
      for (let i = 1; i < frames.length; i++) {
        const a = skeleton(must(frames[i - 1]).pose), b = skeleton(must(frames[i]).pose);
        const chains = [a.arms, b.arms];
        for (let side = 0; side < 2; side++) {
          const midpoint = must(must(chains[0])[side]).map((p, j): Point => [(p[0] + must(must(must(chains[1])[side])[j])[0]) / 2, (p[1] + must(must(must(chains[1])[side])[j])[1]) / 2]);
          expect(Math.abs(distance(must(midpoint[0]), must(midpoint[1])) - 12)).toBeLessThan(0.25);
          expect(Math.abs(distance(must(midpoint[1]), must(midpoint[2])) - 12)).toBeLessThan(0.25);
        }
      }
    }
  });

  test("ball release separates from the hands and resets while invisible", () => {
    for (const key of ["powerThrow", "wallBall"] as const) {
      const scene = sampleScene(key, key === "powerThrow" ? 0.62 : 0.745);
      expect(distance(must(scene.balls[1]).center, skeleton(scene.pose).arms[1][2])).toBeGreaterThan(15);
    }
    expect(must(sampleScene("powerThrow", 0.8).balls[1]).opacity).toBe(0);
  });

  test("built-ins resolve to motion definitions with distinct lifts and equipment", () => {
    const builtIn = (a: ReturnType<typeof libraryFor>["anim"]): AnimKey => {
      if (typeof a !== "string") throw new Error("a built-in has a coded animation");
      return a;
    };
    for (const ex of seedExercises()) expect(builtIn(libraryFor(ex).anim) in MOTIONS).toBe(true);
    const anim = (id: string) => builtIn(libraryFor(must(seedExercises().find(e => e.id === id))).anim);
    expect(anim(EX.powerClean)).not.toBe(anim(EX.deadlift));
    expect(anim(EX.frontSquat)).not.toBe(anim(EX.backSquat));
    expect(anim(EX.wallBall)).not.toBe(anim(EX.thruster));
    // DT is hang power cleans and push presses, not floor cleans and strict presses.
    expect(anim(EX.hangPowerClean)).not.toBe(anim(EX.powerClean));
    expect(anim(EX.pushPress)).not.toBe(anim(EX.overheadPress));
    expect(sampleScene(anim(EX.wallBall), 0).balls.length).toBe(2);
    // High knees is a sprint with the thigh past horizontal, not the jog;
    // the pack row is not the barbell row.
    expect(anim(EX.highKnees)).not.toBe(anim(EX.runInPlace));
    expect(anim(EX.packRow)).not.toBe(anim(EX.barbellRow));
    // Kettlebell work: one bell, its own lifts.
    expect(new Set([anim(EX.kbRow), anim(EX.packRow), anim(EX.barbellRow)]).size).toBe(3);
    expect(new Set([anim(EX.gobletSquat), anim(EX.frontSquat), anim(EX.airSquat)]).size).toBe(3);
    expect(anim(EX.kbCleanPress)).not.toBe(anim(EX.powerClean));
    expect(must(sampleScene(anim(EX.kbCleanPress), 0.6).balls[1]).center[1]).toBeLessThan(20); // pressed overhead
  });

  test("high knees drive the knee above the hip; dead bug keeps hips and shoulders down", () => {
    let highest = Infinity;
    for (let i = 0; i <= 200; i++) {
      const rig = skeleton(sampleScene("highKnees", i / 200).pose);
      highest = Math.min(highest, ...rig.legs.map((l) => must(l[1])[1] - rig.hip[1]));
    }
    expect(highest).toBeLessThan(0);
    for (let i = 0; i <= 200; i++) {
      const rig = skeleton(sampleScene("deadBug", i / 200).pose);
      expect(rig.hip[1]).toBe(86);
      expect(rig.shoulder[1]).toBeCloseTo(86, 5);
    }
  });
});
