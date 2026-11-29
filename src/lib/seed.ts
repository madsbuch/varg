/**
 * The built-in exercises the app ships, each with its own animation
 * (exercise-motion.ts) and cues (library.ts).
 *
 * Programs are not here. The workouts that used to ship built in are the
 * owner's programs now (src/db/first-programs.ts), and only Mímir writes
 * programs, on the phone. Mímir can also create exercises, with an animation
 * it authors (Exercise.guide). An exercise added here by hand still gets its
 * own animation and cues in the same change.
 *
 *  - Exercise ids are permanent. They are foreign keys in the user's SQLite
 *    database and in their personal records. Never rename or reuse one.
 *  - The category fallback in library.ts is for exercises logged by hand;
 *    a built-in that falls back demonstrates the wrong movement, which is
 *    how Air Squat once showed a push-up. `bun run check:content` asserts it.
 *  - Existing installs pick new built-ins up via mergeBuiltIns() on load;
 *    their database was seeded on first launch and is never re-seeded.
 */
import type { Exercise } from "../types";

// Stable IDs so built-in content can be referenced from templates.
export const EX = {
  backSquat: "ex-back-squat",
  frontSquat: "ex-front-squat",
  deadlift: "ex-deadlift",
  benchPress: "ex-bench-press",
  overheadPress: "ex-overhead-press",
  barbellRow: "ex-barbell-row",
  powerClean: "ex-power-clean",
  airSquat: "ex-air-squat",
  pullUp: "ex-pull-up",
  chinUp: "ex-chin-up",
  pushUp: "ex-push-up",
  dip: "ex-dip",
  sitUp: "ex-sit-up",
  plank: "ex-plank",
  flutterKick: "ex-flutter-kick",
  lunge: "ex-lunge",
  burpee: "ex-burpee",
  boxJump: "ex-box-jump",
  boxStepUp: "ex-box-step-up",
  kettlebellSwing: "ex-kb-swing",
  wallBall: "ex-wall-ball",
  thruster: "ex-thruster",
  run: "ex-run",
  ruck: "ex-ruck",
  row: "ex-row-erg",
  assaultBike: "ex-assault-bike",
  farmerCarry: "ex-farmer-carry", // deprecated, see seedExercises()
  farmerCarryDistance: "ex-farmer-carry-distance",
  powerThrow: "ex-power-throw",
  sprintDragCarry: "ex-sprint-drag-carry",
  hangingLegRaise: "ex-hanging-leg-raise",
  benchDip: "ex-bench-dip",
  backLift: "ex-back-lift",
  runInPlace: "ex-run-in-place",
  airBoxing: "ex-air-boxing",
  kneeLift: "ex-knee-lift",
  reverseLunge: "ex-reverse-lunge",
  armCircles: "ex-arm-circles",
  ankleRock: "ex-ankle-rock",
  catCow: "ex-cat-cow",
  hip90Switch: "ex-hip-90-switch",
  worldsGreatestStretch: "ex-worlds-greatest-stretch",
  hipFlexorStretch: "ex-hip-flexor-stretch",
  openBook: "ex-open-book",
  downDogCobra: "ex-down-dog-cobra",
  // Yoga holds, for the Varg Yoga flows.
  childsPose: "ex-childs-pose",
  downwardDog: "ex-downward-dog",
  upwardSalute: "ex-upward-salute",
  standingForwardFold: "ex-standing-forward-fold",
  chairPose: "ex-chair-pose",
  warriorTwo: "ex-warrior-two",
  trianglePose: "ex-triangle-pose",
  treePose: "ex-tree-pose",
  pigeonPose: "ex-pigeon-pose",
  boatPose: "ex-boat-pose",
  bridgePose: "ex-bridge-pose",
  seatedForwardFold: "ex-seated-forward-fold",
  savasana: "ex-savasana",
  // DT's lifts as prescribed: it shipped mapped to Power Clean (from the
  // floor) and Overhead Press (strict). Those ids stay — logged sessions
  // reference them — and DT now points here.
  hangPowerClean: "ex-hang-power-clean",
  pushPress: "ex-push-press",
  // Yoga's low lunge. Same shape as the Kneeling Hip Flexor Stretch, but
  // the flow should say the pose's name, not the stretch's.
  lowLunge: "ex-low-lunge",
  // The road to a first pull-up, and the scaled CrossFit staples.
  ringRow: "ex-ring-row",
  deadHang: "ex-dead-hang",
  scapPull: "ex-scap-pull-up",
  pullupNegative: "ex-pull-up-negative",
  bandPullup: "ex-band-pull-up",
  singleUnder: "ex-single-under",
  doubleUnder: "ex-double-under",
  spinBike: "ex-spin-bike",
  // Full Body EMOM. High knees is a sprint in place with the thigh driven
  // past horizontal, not Run on the Spot's jog; the row is done with a
  // band or a loaded backpack, so it is counted in reps, not kilograms.
  highKnees: "ex-high-knees",
  packRow: "ex-band-backpack-row",
  deadBug: "ex-dead-bug",
  // Kettlebell EMOM. Weighed in kilograms like the swing.
  gobletSquat: "ex-goblet-squat",
  kbCleanPress: "ex-kb-clean-press",
  kbRow: "ex-kb-row",
} as const;

export function seedExercises(): Exercise[] {
  const e = (
    id: string,
    name: string,
    category: Exercise["category"],
    metric: Exercise["metric"],
    muscles: string[],
  ): Exercise => ({ id, name, category, metric, muscles, builtIn: true });

  return [
    e(EX.backSquat, "Back Squat", "strength", "weight_reps", [
      "quads",
      "glutes",
    ]),
    e(EX.frontSquat, "Front Squat", "strength", "weight_reps", [
      "quads",
      "core",
    ]),
    e(EX.deadlift, "Deadlift", "strength", "weight_reps", [
      "posterior chain",
      "back",
    ]),
    e(EX.benchPress, "Bench Press", "strength", "weight_reps", [
      "chest",
      "triceps",
    ]),
    e(EX.overheadPress, "Overhead Press", "strength", "weight_reps", [
      "shoulders",
      "triceps",
    ]),
    e(EX.barbellRow, "Barbell Row", "strength", "weight_reps", [
      "back",
      "biceps",
    ]),
    e(EX.powerClean, "Power Clean", "strength", "weight_reps", ["full body"]),
    e(EX.hangPowerClean, "Hang Power Clean", "strength", "weight_reps", ["full body", "traps"]),
    e(EX.pushPress, "Push Press", "strength", "weight_reps", ["shoulders", "triceps", "legs"]),
    e(EX.thruster, "Thruster", "conditioning", "weight_reps", ["full body"]),
    e(EX.kettlebellSwing, "Kettlebell Swing", "conditioning", "weight_reps", [
      "posterior chain",
    ]),
    e(EX.wallBall, "Wall Ball", "conditioning", "weight_reps", [
      "legs",
      "shoulders",
    ]),
    // A carry is a distance under load, not a set of reps. The original
    // ex-farmer-carry is weight_reps: it asked for a rep count on a walk,
    // offered no distance field, and minted an Est. 1RM from whatever
    // number was typed. It cannot be corrected in place — mergeBuiltIns()
    // only adds ids it has never seen, and the SQLite loader only writes
    // rows it does not already know, so editing a shipped exercise's name,
    // metric or muscles is a no-op on every device except a fresh install.
    // A semantic correction therefore ships as a NEW id with templates
    // repointed. The old id keeps its library.ts entry so existing
    // history and personal records still resolve to the right movement,
    // and it is left out of this list so no fresh install offers both.
    e(
      EX.farmerCarryDistance,
      "Farmer's Carry",
      "conditioning",
      "distance_time",
      ["grip", "core"],
    ),
    e(EX.airSquat, "Air Squat", "bodyweight", "reps", ["quads", "glutes"]),
    e(EX.pullUp, "Pull-up", "bodyweight", "reps", ["back", "biceps"]),
    e(EX.chinUp, "Chin-up", "bodyweight", "reps", ["back", "biceps"]),
    e(EX.pushUp, "Push-up", "bodyweight", "reps", ["chest", "triceps"]),
    e(EX.dip, "Dip", "bodyweight", "reps", ["chest", "triceps"]),
    e(EX.benchDip, "Bench Dip", "bodyweight", "reps", ["triceps", "chest"]),
    e(EX.sitUp, "Sit-up", "core", "reps", ["core"]),
    e(EX.backLift, "Back Lift", "core", "reps", ["lower back", "glutes"]),
    e(EX.flutterKick, "Flutter Kick", "core", "reps", ["core"]),
    e(EX.hangingLegRaise, "Hanging Leg Raise", "core", "reps", ["core"]),
    e(EX.lunge, "Walking Lunge", "bodyweight", "reps", ["quads", "glutes"]),
    e(EX.reverseLunge, "Reverse Lunge", "bodyweight", "reps", [
      "quads",
      "glutes",
      "hip flexors",
    ]),
    e(EX.kneeLift, "Standing Knee Lift", "bodyweight", "reps", [
      "hip flexors",
      "core",
    ]),
    e(EX.armCircles, "Arm Circles", "bodyweight", "time", [
      "shoulders",
      "upper back",
    ]),
    e(EX.ankleRock, "Ankle Rock", "bodyweight", "time", ["ankles", "calves"]),
    e(EX.catCow, "Cat-Cow", "core", "time", ["spine", "core"]),
    e(EX.hip90Switch, "90/90 Hip Switch", "bodyweight", "time", [
      "hips",
      "glutes",
    ]),
    e(
      EX.worldsGreatestStretch,
      "World's Greatest Stretch",
      "bodyweight",
      "time",
      ["hips", "spine", "hamstrings"],
    ),
    e(
      EX.hipFlexorStretch,
      "Kneeling Hip Flexor Stretch",
      "bodyweight",
      "time",
      ["hip flexors", "quads"],
    ),
    e(EX.openBook, "Open Book", "core", "time", ["spine", "shoulders"]),
    e(EX.downDogCobra, "Down Dog to Cobra", "bodyweight", "time", [
      "shoulders",
      "spine",
      "calves",
    ]),
    e(EX.childsPose, "Child's Pose", "bodyweight", "time", ["back", "hips"]),
    e(EX.downwardDog, "Downward Dog", "bodyweight", "time", ["hamstrings", "calves", "shoulders"]),
    e(EX.upwardSalute, "Upward Salute", "bodyweight", "time", ["shoulders", "spine"]),
    e(EX.standingForwardFold, "Standing Forward Fold", "bodyweight", "time", ["hamstrings", "back"]),
    e(EX.chairPose, "Chair Pose", "bodyweight", "time", ["quads", "glutes", "shoulders"]),
    e(EX.warriorTwo, "Warrior II", "bodyweight", "time", ["quads", "hips", "shoulders"]),
    e(EX.trianglePose, "Triangle Pose", "bodyweight", "time", ["hamstrings", "hips", "obliques"]),
    e(EX.treePose, "Tree Pose", "bodyweight", "time", ["balance", "ankles", "hips"]),
    e(EX.pigeonPose, "Pigeon Pose", "bodyweight", "time", ["glutes", "hips"]),
    e(EX.boatPose, "Boat Pose", "core", "time", ["core", "hip flexors"]),
    e(EX.bridgePose, "Bridge Pose", "bodyweight", "time", ["glutes", "hamstrings", "spine"]),
    e(EX.seatedForwardFold, "Seated Forward Fold", "bodyweight", "time", ["hamstrings", "back"]),
    e(EX.savasana, "Savasana", "bodyweight", "time", ["recovery"]),
    e(EX.lowLunge, "Low Lunge", "bodyweight", "time", ["hip flexors", "quads"]),
    e(EX.ringRow, "Ring Row", "bodyweight", "reps", ["back", "biceps"]),
    e(EX.deadHang, "Dead Hang", "bodyweight", "time", ["grip", "shoulders"]),
    e(EX.scapPull, "Scapular Pull-up", "bodyweight", "reps", ["lats", "shoulders"]),
    e(EX.pullupNegative, "Pull-up Negative", "bodyweight", "reps", ["lats", "biceps"]),
    e(EX.bandPullup, "Band-Assisted Pull-up", "bodyweight", "reps", ["lats", "biceps"]),
    e(EX.singleUnder, "Single-Under", "conditioning", "reps", ["calves", "coordination"]),
    e(EX.doubleUnder, "Double-Under", "conditioning", "reps", ["calves", "coordination"]),
    e(EX.spinBike, "Spin Bike", "cardio", "time", ["legs", "conditioning"]),
    e(EX.burpee, "Burpee", "conditioning", "reps", ["full body"]),
    e(EX.highKnees, "High Knees", "cardio", "time", ["hip flexors", "conditioning"]),
    e(EX.packRow, "Band or Backpack Row", "strength", "reps", ["back", "biceps"]),
    e(EX.deadBug, "Dead Bug", "core", "reps", ["core", "hip flexors"]),
    e(EX.gobletSquat, "Goblet Squat", "strength", "weight_reps", ["quads", "glutes", "core"]),
    e(EX.kbCleanPress, "Kettlebell Clean & Press", "strength", "weight_reps", ["shoulders", "posterior chain", "core"]),
    e(EX.kbRow, "Single-Arm Kettlebell Row", "strength", "weight_reps", ["back", "biceps"]),
    e(EX.boxJump, "Box Jump", "conditioning", "reps", ["legs"]),
    e(EX.boxStepUp, "Box Step-up", "conditioning", "reps", ["legs", "glutes"]),
    // Both ACFT events are scored on a single effort: metres thrown, and
    // the 250 m shuttle's clock time. They are distance_time and not time
    // because a "time" PR is a maximum (prs.ts) — for a for-time event
    // that would record the athlete's worst run as their record.
    e(EX.powerThrow, "Standing Power Throw", "conditioning", "distance_time", [
      "full body",
    ]),
    e(
      EX.sprintDragCarry,
      "Sprint-Drag-Carry",
      "conditioning",
      "distance_time",
      ["full body"],
    ),
    e(EX.plank, "Plank", "core", "time", ["core"]),
    e(EX.run, "Run", "cardio", "distance_time", ["conditioning"]),
    e(EX.runInPlace, "Run on the Spot", "cardio", "time", ["conditioning"]),
    e(EX.airBoxing, "Air Boxing", "cardio", "time", [
      "conditioning",
      "shoulders",
    ]),
    e(EX.ruck, "Ruck March", "ruck", "distance_time", ["conditioning", "legs"]),
    e(EX.row, "Row (Erg)", "cardio", "distance_time", ["conditioning"]),
    e(EX.assaultBike, "Assault Bike", "cardio", "distance_time", [
      "conditioning",
    ]),
  ];
}
