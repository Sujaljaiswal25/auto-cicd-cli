import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { DeployQueue } from '../src/utils/deploy-queue.js';

/** A job whose completion the test controls. */
interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
  reject: (err: unknown) => void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Let queued microtasks/then-chains run. */
const flush = () => new Promise<void>((r) => setImmediate(r));

function harness() {
  const started: string[] = [];
  const jobs = new Map<string, Deferred>();
  const errors: Array<{ err: unknown; job: string }> = [];
  const queue = new DeployQueue<string>(
    (job) => {
      started.push(job);
      const d = deferred();
      jobs.set(job, d);
      return d.promise;
    },
    (err, job) => errors.push({ err, job }),
  );
  return { queue, started, jobs, errors };
}

let unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);

beforeEach(() => {
  unhandled = [];
  process.on('unhandledRejection', onUnhandled);
});

afterEach(async () => {
  await flush();
  process.off('unhandledRejection', onUnhandled);
  expect(unhandled).toEqual([]);
});

describe('DeployQueue', () => {
  it('starts a single job asynchronously and becomes idle when it finishes', async () => {
    const { queue, started, jobs } = harness();

    expect(queue.enqueue('a')).toBe('started');
    expect(started).toEqual([]); // never started inside enqueue()
    expect(queue.isRunning).toBe(true);

    await flush();
    expect(started).toEqual(['a']);

    jobs.get('a')!.resolve();
    await queue.whenIdle();
    expect(queue.isRunning).toBe(false);
    expect(queue.hasPending).toBe(false);
  });

  it('queues a second job while one is running', async () => {
    const { queue, started } = harness();
    queue.enqueue('a');
    await flush();

    expect(queue.enqueue('b')).toBe('queued');
    expect(queue.hasPending).toBe(true);
    expect(started).toEqual(['a']);
  });

  it('replaces the pending job with a newer one', async () => {
    const { queue, started, jobs } = harness();
    queue.enqueue('a');
    await flush();
    queue.enqueue('b');

    expect(queue.enqueue('c')).toBe('replaced-pending');

    jobs.get('a')!.resolve();
    await flush();
    expect(started).toEqual(['a', 'c']); // 'b' never runs
  });

  it('drains in order and then becomes idle', async () => {
    const { queue, started, jobs } = harness();
    queue.enqueue('a');
    await flush();
    queue.enqueue('b');

    const idle = queue.whenIdle();
    let idleResolved = false;
    void idle.then(() => (idleResolved = true));

    jobs.get('a')!.resolve();
    await flush();
    expect(started).toEqual(['a', 'b']);
    expect(idleResolved).toBe(false);

    jobs.get('b')!.resolve();
    await idle;
    expect(idleResolved).toBe(true);
    expect(queue.isRunning).toBe(false);
  });

  it('a rejected job does not block the next one and is reported', async () => {
    const { queue, started, jobs, errors } = harness();
    queue.enqueue('a');
    await flush();
    queue.enqueue('b');

    const boom = new Error('boom');
    jobs.get('a')!.reject(boom);
    await flush();

    expect(errors).toEqual([{ err: boom, job: 'a' }]);
    expect(started).toEqual(['a', 'b']);
    jobs.get('b')!.resolve();
    await queue.whenIdle();
  });

  it('a run function that throws synchronously does not block the next one', async () => {
    const errors: unknown[] = [];
    const ran: string[] = [];
    const queue = new DeployQueue<string>(
      (job) => {
        ran.push(job);
        if (job === 'bad') throw new Error('sync throw');
        return Promise.resolve();
      },
      (err) => errors.push(err),
    );

    expect(queue.enqueue('bad')).toBe('started');
    expect(queue.enqueue('good')).toBe('queued');
    await queue.whenIdle();

    expect(ran).toEqual(['bad', 'good']);
    expect(errors).toHaveLength(1);
  });

  it('survives an onError callback that throws', async () => {
    const ran: string[] = [];
    const queue = new DeployQueue<string>(
      async (job) => {
        ran.push(job);
        if (job === 'bad') throw new Error('fail');
      },
      () => {
        throw new Error('reporter failed');
      },
    );
    queue.enqueue('bad');
    queue.enqueue('good');
    await queue.whenIdle();
    expect(ran).toEqual(['bad', 'good']);
  });

  it('works without an onError callback', async () => {
    const queue = new DeployQueue<string>(async () => {
      throw new Error('ignored');
    });
    queue.enqueue('a');
    await queue.whenIdle();
    expect(queue.isRunning).toBe(false);
  });

  it('clearPending() drops the pending job so it never runs', async () => {
    const { queue, started, jobs } = harness();
    queue.enqueue('a');
    await flush();
    queue.enqueue('b');

    expect(queue.clearPending()).toBe('b');
    expect(queue.hasPending).toBe(false);
    expect(queue.clearPending()).toBeUndefined();

    jobs.get('a')!.resolve();
    await queue.whenIdle();
    expect(started).toEqual(['a']);
  });

  it('close() rejects new jobs but does not cancel the running one', async () => {
    const { queue, started, jobs } = harness();
    queue.enqueue('a');
    await flush();

    queue.close();
    expect(queue.enqueue('b')).toBe('closed');
    expect(queue.isRunning).toBe(true);

    jobs.get('a')!.resolve();
    await queue.whenIdle();
    expect(started).toEqual(['a']);
  });

  it('whenIdle() on an empty queue resolves immediately', async () => {
    const { queue } = harness();
    let resolved = false;
    void queue.whenIdle().then(() => (resolved = true));
    await Promise.resolve();
    await Promise.resolve();
    expect(resolved).toBe(true);
  });
});
