import { classQuestionJob } from "./class-question.js";
import { morningJob } from "./morning.js";
import { phaseReviewJob } from "./phase-review.js";
import type { Job } from "./runner.js";
import { weeklyBackupJob } from "./weekly-backup.js";

/** Every scheduled job; the 15-minute tick runs the ones whose window is open. */
export const JOBS: Job[] = [classQuestionJob, morningJob, phaseReviewJob, weeklyBackupJob];
