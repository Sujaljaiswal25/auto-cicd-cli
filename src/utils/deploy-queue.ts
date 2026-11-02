export type EnqueueResult = 'started' | 'queued' | 'replaced-pending' | 'closed';

/**
 * At most one running job and one pending job. A newer job replaces the pending one.
 * The run function is injected; jobs always start asynchronously (never inside `enqueue`),
 * and errors from `run` or `onError` never escape as unhandled rejections.
 */
export class DeployQueue<T> {
  private running = false;
  private pending: { job: T } | undefined;
  private closed = false;
  private idleWaiters: Array<() => void> = [];

  constructor(
    private readonly run: (job: T) => Promise<unknown>,
    private readonly onError?: (err: unknown, job: T) => void,
  ) {}

  /** Start the job now, or keep it as the single pending job. */
  public enqueue(job: T): EnqueueResult {
    if (this.closed) return 'closed';
    if (!this.running) {
      this.start(job);
      return 'started';
    }
    const replaced = this.pending !== undefined;
    this.pending = { job };
    return replaced ? 'replaced-pending' : 'queued';
  }

  public get isRunning(): boolean {
    return this.running;
  }

  public get hasPending(): boolean {
    return this.pending !== undefined;
  }

  /** Drop the pending job (if any) and return it. A running job is not affected. */
  public clearPending(): T | undefined {
    const dropped = this.pending?.job;
    this.pending = undefined;
    return dropped;
  }

  /** Reject future jobs. A running job is not cancelled; a pending job still runs unless cleared. */
  public close(): void {
    this.closed = true;
  }

  /** Resolve once nothing is running and nothing is pending. */
  public whenIdle(): Promise<void> {
    if (!this.running && !this.pending) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  private start(job: T): void {
    this.running = true;
    Promise.resolve()
      .then(() => this.run(job))
      .catch((err: unknown) => {
        try {
          this.onError?.(err, job);
        } catch {
          // an error reporter must never break the queue
        }
      })
      .finally(() => {
        this.running = false;
        const next = this.pending;
        this.pending = undefined;
        if (next) {
          this.start(next.job);
          return;
        }
        const waiters = this.idleWaiters;
        this.idleWaiters = [];
        for (const resolve of waiters) resolve();
      })
      .catch(() => undefined);
  }
}
