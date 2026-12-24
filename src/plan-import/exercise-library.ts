/**
 * Exercises that were not in the first plan. Each one's plan name is its own name, so a plan can
 * use it as it is. The catalog (`exercise-catalog.ts`) joins both lists.
 *
 * `bodyweight_plus` is not used here on purpose: the engine reads that type as THE pull-up (gate,
 * assistance). So chin-ups and dips count reps only.
 */
import type { CatalogExercise, Tag } from "./types.js";

export interface LibraryExercise {
  exercise: CatalogExercise;
  tags: Tag[];
}

type Extra = { aliases?: string[]; main?: boolean };

function row(
  type: CatalogExercise["type"],
  load_basis: CatalogExercise["load_basis"],
  equipment_slug: string | null,
) {
  return (
    slug: string,
    name: string,
    muscle_group: string,
    tags: Tag[],
    { aliases = [], main = false }: Extra = {},
  ): LibraryExercise => ({
    exercise: {
      slug,
      name,
      aliases,
      muscle_group,
      type,
      load_basis,
      equipment_slug,
      is_main_lift: main,
      review_note: null,
    },
    tags,
  });
}

const barbell = row("weighted", "barbell_total", "barbell");
const dumbbell = row("weighted", "per_hand", "dumbbells");
const kettlebell = row("weighted", "per_hand", "kettlebell");
const cable = row("weighted", "stack", "cable_stack");
const machine = row("weighted", "stack", "stack_machine");
const plates = row("weighted", "stack", "plate_machine");
const reps = row("bodyweight_reps", null, null);
const barReps = row("bodyweight_reps", null, "pullup");
const hold = row("timed", null, null);
const barHold = row("timed", null, "pullup");
const cardio = row("hiit", null, null);
const mobility = row("mobility", null, null);

export const LIBRARY: LibraryExercise[] = [
  // Front lever: one exercise per position (see FRONT_LEVER_STEPS), then its strength work.
  barHold("front_lever_tuck", "Tuck front lever", "back", ["skill_strength"], {
    aliases: ["front lever tuck"],
  }),
  barHold("front_lever_advanced_tuck", "Advanced tuck front lever", "back", ["skill_strength"], {
    aliases: ["front lever advanced tuck", "adv tuck front lever"],
  }),
  barHold("front_lever_one_leg", "One-leg front lever", "back", ["skill_strength"], {
    aliases: ["single-leg front lever"],
  }),
  barHold("front_lever_straddle", "Straddle front lever", "back", ["skill_strength"], {
    aliases: ["front lever straddle"],
  }),
  barHold("front_lever_full", "Full front lever", "back", ["skill_strength"]),
  // Not a step, and apart from the tuck, so assisted seconds do not mix with real ones.
  barHold("front_lever_tuck_band", "Band-assisted tuck front lever", "back", ["skill_strength"], {
    aliases: ["assisted tuck front lever"],
  }),
  barReps("front_lever_raise_tuck", "Tuck front lever raise", "back", ["skill_strength"]),
  barReps("front_lever_row_tuck", "Tuck front lever row", "back", ["skill_strength"]),
  barReps("front_lever_negative", "Front lever negative", "back", ["skill_strength"]),

  // Back
  barReps("chin_up", "Chin-up", "back", ["vertical_pull"]),
  barReps("pull_up_negative", "Pull-up negative", "back", ["vertical_pull"], {
    aliases: ["negative pull-up"],
  }),
  barReps("scapular_pull_up", "Scapular pull-up", "back", ["prehab"], {
    aliases: ["scap pull-up"],
  }),
  dumbbell("db_row", "One-arm DB row", "back", ["row"], {
    aliases: ["DB row", "dumbbell row", "one-arm dumbbell row"],
  }),
  dumbbell("chest_supported_db_row", "Chest-supported DB row", "back", ["row"], {
    aliases: ["chest-supported dumbbell row", "incline DB row"],
  }),
  barbell("barbell_row", "Barbell row", "back", ["row"], { aliases: ["bent-over row"] }),
  plates("t_bar_row", "T-bar row", "back", ["row"]),
  cable("straight_arm_pulldown", "Straight-arm pulldown", "back", ["accessory"]),
  dumbbell("db_pullover", "DB pullover", "back", ["accessory"], { aliases: ["dumbbell pullover"] }),
  dumbbell("db_shrug", "DB shrug", "traps", ["accessory"], {
    aliases: ["shrugs", "dumbbell shrug"],
  }),
  reps("back_extension", "Back extension", "lower back", ["hinge"], {
    aliases: ["hyperextension"],
  }),

  // Chest
  dumbbell("db_bench_press", "DB bench press", "chest", ["horizontal_press"], {
    aliases: ["DB bench", "dumbbell bench press", "dumbbell bench"],
    main: true,
  }),
  barbell("incline_bench_press", "Incline bench press", "chest", ["horizontal_press"], {
    aliases: ["incline barbell bench"],
  }),
  dumbbell("db_floor_press", "DB floor press", "chest", ["horizontal_press"], {
    aliases: ["dumbbell floor press"],
  }),
  machine("chest_press_machine", "Chest press machine", "chest", ["horizontal_press"], {
    aliases: ["machine chest press"],
  }),
  reps("dip", "Dip", "chest", ["horizontal_press"], { aliases: ["dips", "parallel bar dip"] }),
  reps("ring_dip", "Ring dip", "chest", ["horizontal_press"]),
  reps("push_up", "Push-up", "chest", ["horizontal_press"], { aliases: ["press-up"] }),
  reps("ring_push_up", "Ring push-up", "chest", ["horizontal_press"]),
  reps("decline_push_up", "Decline push-up", "chest", ["horizontal_press"], {
    aliases: ["feet-elevated push-up"],
  }),
  dumbbell("db_fly", "DB fly", "chest", ["accessory"], { aliases: ["dumbbell fly"] }),
  cable("cable_fly", "Cable fly", "chest", ["accessory"], { aliases: ["cable crossover"] }),

  // Shoulders
  dumbbell("db_shoulder_press", "DB shoulder press", "shoulders", ["vertical_press"], {
    aliases: ["dumbbell shoulder press", "seated DB press"],
    main: true,
  }),
  dumbbell("one_arm_db_press", "One-arm DB press", "shoulders", ["vertical_press"]),
  dumbbell("arnold_press", "Arnold press", "shoulders", ["vertical_press"]),
  barbell("push_press", "Push press", "shoulders", ["vertical_press"]),
  reps("pseudo_planche_push_up", "Pseudo planche push-up", "shoulders", ["horizontal_press"]),
  hold("wall_handstand_hold", "Wall handstand hold", "shoulders", ["skill_practice"], {
    aliases: ["chest-to-wall handstand"],
  }),
  reps("wall_walk", "Wall walk", "shoulders", ["skill_practice"]),
  cable("cable_lateral_raise", "Cable lateral raise", "shoulders", ["accessory"]),
  dumbbell("rear_delt_fly", "Rear delt fly", "rear delts", ["prehab"], {
    aliases: ["reverse fly"],
  }),
  dumbbell("db_external_rotation", "DB external rotation", "rear delts", ["prehab"], {
    aliases: ["external rotation"],
  }),
  dumbbell("prone_y_raise", "Prone Y raise", "rear delts", ["prehab"], { aliases: ["Y raise"] }),
  reps("band_pull_apart", "Band pull-apart", "rear delts", ["prehab"]),

  // Arms
  dumbbell("db_curl", "DB curl", "biceps", ["accessory"], { aliases: ["dumbbell curl"] }),
  dumbbell("hammer_curl", "Hammer curl", "biceps", ["accessory"]),
  dumbbell("incline_db_curl", "Incline DB curl", "biceps", ["accessory"], {
    aliases: ["incline dumbbell curl"],
  }),
  barbell("barbell_curl", "Barbell curl", "biceps", ["accessory"]),
  cable("cable_curl", "Cable curl", "biceps", ["accessory"]),
  dumbbell("db_overhead_triceps", "DB overhead triceps extension", "triceps", ["accessory"], {
    aliases: ["overhead triceps extension"],
  }),
  dumbbell("db_skull_crusher", "DB skull crusher", "triceps", ["accessory"], {
    aliases: ["skull crusher"],
  }),
  barbell("close_grip_bench_press", "Close-grip bench press", "triceps", ["horizontal_press"]),
  reps("diamond_push_up", "Diamond push-up", "triceps", ["horizontal_press"]),

  // Legs, knee
  barbell("front_squat", "Front squat", "quads", ["squat"], { main: true }),
  dumbbell("goblet_squat", "Goblet squat", "quads", ["squat"]),
  plates("leg_press", "Leg press", "quads", ["squat"]),
  dumbbell("walking_lunge", "Walking lunge", "quads", ["unilateral_leg"], {
    aliases: ["lunge", "lunges"],
  }),
  dumbbell("reverse_lunge", "Reverse lunge", "quads", ["unilateral_leg"]),
  dumbbell("step_up", "DB step-up", "quads", ["unilateral_leg"], { aliases: ["step-up"] }),
  reps("pistol_squat", "Pistol squat", "quads", ["unilateral_leg"], { aliases: ["pistols"] }),
  machine("leg_extension", "Leg extension", "quads", ["accessory"]),

  // Legs, hip and calves
  barbell("deadlift", "Deadlift", "hamstrings", ["hinge"], { main: true }),
  dumbbell("db_romanian_deadlift", "DB Romanian deadlift", "hamstrings", ["hinge"], {
    aliases: ["DB RDL", "dumbbell RDL"],
  }),
  dumbbell("single_leg_rdl", "Single-leg RDL", "hamstrings", ["hinge"], {
    aliases: ["one-leg RDL"],
  }),
  barbell("hip_thrust", "Hip thrust", "glutes", ["hinge"]),
  kettlebell("kettlebell_swing", "Kettlebell swing", "glutes", ["hinge"], {
    aliases: ["KB swing"],
  }),
  machine("leg_curl", "Leg curl", "hamstrings", ["accessory"], { aliases: ["hamstring curl"] }),
  reps("nordic_curl", "Nordic curl", "hamstrings", ["accessory"]),
  dumbbell("db_calf_raise", "DB calf raise", "calves", ["accessory"], {
    aliases: ["calf raise", "standing calf raise"],
  }),

  // Core
  hold("plank", "Plank", "core", ["core"]),
  hold("side_plank", "Side plank", "core", ["core"]),
  hold("hollow_hold", "Hollow hold", "core", ["core"], { aliases: ["hollow body hold"] }),
  hold("l_sit", "L-sit", "core", ["core"]),
  barReps("toes_to_bar", "Toes-to-bar", "core", ["core"]),
  reps("ab_wheel", "Ab wheel", "core", ["core"], { aliases: ["ab rollout"] }),
  reps("dead_bug", "Dead bug", "core", ["core"]),
  reps("dragon_flag", "Dragon flag", "core", ["core"]),
  cable("cable_crunch", "Cable crunch", "core", ["core"]),
  cable("pallof_press", "Pallof press", "core", ["core"]),

  // Cardio and mobility
  cardio("bike_steady", "Steady bike", "cardio", ["hiit"], { aliases: ["easy bike"] }),
  cardio("row_erg", "Rowing machine", "cardio", ["hiit"], { aliases: ["erg", "rower"] }),
  mobility("yoga", "Yoga", "mobility", ["mobility"]),
];

export interface SkillStep {
  slug: string;
  order: number;
  /** Move on when every set reaches this hold in good form (the lifter's call, not logged), in SKILL_GATE_SESSIONS sessions in a row. */
  gate_s: number | null;
}

/** Easiest to hardest. The lifter decides the move; the bot never schedules it by date. */
export const FRONT_LEVER_STEPS: readonly SkillStep[] = [
  { slug: "front_lever_tuck", order: 1, gate_s: 15 },
  { slug: "front_lever_advanced_tuck", order: 2, gate_s: 12 },
  { slug: "front_lever_one_leg", order: 3, gate_s: 10 },
  { slug: "front_lever_straddle", order: 4, gate_s: 8 },
  { slug: "front_lever_full", order: 5, gate_s: null },
];
export const SKILL_GATE_SESSIONS = 2;
