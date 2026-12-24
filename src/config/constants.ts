import type { Weekday } from "../plan-import/types.js";

export const APP_TIMEZONE = "Europe/Rome";

/**
 * Day focus lines of a plan without its own `day_focus` (the first plan). Kept equal to
 * `day_focus` in seed/hybrid-strength-plan.json (see unit test).
 */
export const DAY_FOCUS: Record<Weekday, string> = {
  mon: "Pull + hinge",
  tue: "HSPU + push + squat",
  wed: "HIIT + mobility",
  thu: "Calisthenics class",
  fri: "Full-body strength",
};
