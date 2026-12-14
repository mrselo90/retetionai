/**
 * BullMQ attempt bookkeeping shared by the workers.
 *
 * Each job carries its own `opts.attempts` (the API adds jobs with its own
 * options, not the worker-side queue defaults), so decisions about "last try"
 * must read the job's options, never a queue-wide constant.
 */

type JobAttemptsLike = {
  attemptsMade?: number;
  opts?: { attempts?: number };
};

/** Total tries a job is allowed; BullMQ treats a missing value as 1. */
export function jobMaxAttempts(job: JobAttemptsLike): number {
  const attempts = job.opts?.attempts;
  return typeof attempts === 'number' && attempts > 0 ? attempts : 1;
}

/**
 * Inside the processor: is the run in progress the job's last try?
 * `attemptsMade` counts finished (failed) tries, so the current run is
 * number attemptsMade + 1.
 */
export function isFinalAttempt(job: JobAttemptsLike): boolean {
  return (job.attemptsMade ?? 0) + 1 >= jobMaxAttempts(job);
}

/** After a failure: has the job used up all of its tries? */
export function hasExhaustedAttempts(job: JobAttemptsLike): boolean {
  return (job.attemptsMade ?? 0) >= jobMaxAttempts(job);
}
