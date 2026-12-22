/** A controller belongs to one transcript, even if a provider reuses a tool ID. */
export class SubagentRuns {
  private jobs = new WeakMap<object, { controller: AbortController; started: boolean }>();

  state(key: object) {
    const job = this.jobs.get(key);
    if (job) return job.controller.signal.aborted ? "Stopping" : job.started ? "Running" : "Waiting";
  }

  stop(key: object) { this.jobs.get(key)?.controller.abort(); }

  async run<T>(key: object, parent: AbortSignal, work: (signal: AbortSignal) => Promise<T>,
               change: () => void, previous?: Promise<void>): Promise<T | undefined> {
    if (this.jobs.has(key)) throw Error("Subagent already running");
    const job = { controller: new AbortController(), started: !previous };
    const signal = AbortSignal.any([job.controller.signal, parent]);
    this.jobs.set(key, job);
    change();
    try {
      if (previous) await previous;
      if (signal.aborted) return;
      job.started = true;
      change();
      const result = await work(signal);
      if (!signal.aborted) return result;
    } finally {
      this.jobs.delete(key);
      change();
    }
  }
}
