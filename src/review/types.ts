/** Shapes shared by the review modules and the `reviews` table. */

/** The coach's answer. */
export interface Review {
  summary: string;
  improved: string[];
  stuck: string[];
  fatigue: string;
  changes: { what: string; why: string }[];
}

export interface ReviewResult {
  review: Review;
  /** The Telegram message, built once: a later send needs no facts. */
  text: string;
}
