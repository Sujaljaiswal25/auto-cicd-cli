import { spawn, ChildProcess } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { DeployConfig } from '../types/index.js';
import { DEPLOY_ERROR_SUGGESTIONS, DeployError } from '../utils/errors.js';
import { createLineSplitter } from '../utils/line-splitter.js';

/** Time between SIGTERM and SIGKILL after a deploy times out. */
export const DEFAULT_KILL_GRACE_MS = 10_000;
/** Time between SIGTERM and SIGKILL after a deploy is aborted (e.g. second Ctrl+C on `serve`). */
export const ABORT_KILL_GRACE_MS = 3_000;
/** How long to wait for output pipes to close after the process exited. */
export const CLOSE_GRACE_MS = 5_000;

const IS_WINDOWS = process.platform === 'win32';

export type DeployStatus = 'success' | 'failed' | 'timeout' | 'aborted' | 'error';
export type DeployStream = 'stdout' | 'stderr';

export interface DeployResult {
  status: DeployStatus;
  exitCode: number | null;
  signal: string | null;
  durationMs: number;
  startedAt: string;
  finishedAt: string;
  /** Set only when status is 'error' (the command could not be started). */
  error?: DeployError;
}

export interface RunDeployOptions {
  config: DeployConfig;
  /** "owner/name" */
  repo: string;
  branch: string;
  /** Validated commit SHA, or null. */
  commit: string | null;
  onOutput?: (stream: DeployStream, line: string) => void;
  /** Internal override of `config.timeoutSeconds` (tests). */
  timeoutMs?: number;
  /** Internal override of the SIGTERM → SIGKILL grace period for both timeout and abort (tests). */
  killGraceMs?: number;
  /** Abort the deploy: same SIGTERM → SIGKILL process-group path as a timeout; status 'aborted'. */
  signal?: AbortSignal;
}

type Finish = (status: DeployStatus, exitCode: number | null, signal: string | null, error?: DeployError) => DeployResult;

export class DeployService {
  /**
   * Run the deploy command without a shell. Never rejects: every outcome,
   * including spawn failures and unexpected exceptions, resolves to a DeployResult.
   */
  public async runDeploy(opts: RunDeployOptions): Promise<DeployResult> {
    const startedAt = new Date();
    const t0 = performance.now();
    const finish: Finish = (status, exitCode, signal, error) => ({
      status,
      exitCode,
      signal,
      durationMs: Math.max(0, Math.round(performance.now() - t0)),
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      ...(error ? { error } : {}),
    });

    try {
      if (opts.signal?.aborted) return finish('aborted', null, null);
      if (opts.config.cwd) {
        const cwdError = await this.checkCwd(opts.config.cwd);
        if (cwdError) return finish('error', null, null, cwdError);
      }
      if (opts.signal?.aborted) return finish('aborted', null, null);
      return await this.spawnAndWait(opts, this.buildEnv(opts), finish);
    } catch (err: unknown) {
      // Never include err.message: it may echo args. The code/name is enough to diagnose.
      const code = (err as { code?: string } | null)?.code ?? (err instanceof Error ? err.name : 'unknown error');
      return finish('error', null, null, new DeployError(`Deploy failed unexpectedly (${code}).`));
    }
  }

  private buildEnv(opts: RunDeployOptions): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      AUTO_CICD_REPO: opts.repo,
      AUTO_CICD_BRANCH: opts.branch,
    };
    if (opts.commit !== null) {
      env.AUTO_CICD_COMMIT = opts.commit;
    } else {
      delete env.AUTO_CICD_COMMIT;
    }
    return env;
  }

  private async checkCwd(cwd: string): Promise<DeployError | null> {
    const fix = 'Create it on this server, or change it with `auto-cicd-cli config set-deploy --cwd <dir> -- <command>`.';
    try {
      const info = await stat(cwd);
      return info.isDirectory() ? null : new DeployError(`Deploy directory is not a directory: ${cwd}`, [fix]);
    } catch (err: unknown) {
      const code = (err as { code?: string }).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return new DeployError(`Deploy directory does not exist: ${cwd}`, [fix]);
      }
      return new DeployError(`Cannot access deploy directory: ${cwd} (${code ?? 'unknown error'})`, [
        'Check that the user running `serve` can read and enter this directory.',
        fix,
      ]);
    }
  }

  private toSpawnError(err: unknown, command: string): DeployError {
    const code = (err as { code?: string } | null)?.code;
    const suggestions = IS_WINDOWS
      ? [
          ...DEPLOY_ERROR_SUGGESTIONS,
          'On Windows, .cmd/.bat wrappers (like `npm`) cannot run without a shell. Run `node <script>` or an .exe instead.',
        ]
      : DEPLOY_ERROR_SUGGESTIONS;

    if (code === 'ENOENT') return new DeployError(`Deploy command not found: ${command}`, suggestions);
    if (code === 'EACCES') return new DeployError(`Deploy command is not executable: ${command}`, suggestions);
    return new DeployError(`Deploy command failed to start: ${command} (${code ?? 'unknown error'})`, suggestions);
  }

  private spawnAndWait(opts: RunDeployOptions, env: NodeJS.ProcessEnv, finish: Finish): Promise<DeployResult> {
    const { config } = opts;
    const timeoutMs = opts.timeoutMs ?? config.timeoutSeconds * 1000;

    return new Promise<DeployResult>((resolve) => {
      let settled = false;
      // First stop reason wins: an abort after a timeout stays 'timeout' and vice versa.
      let stopReason: 'timeout' | 'aborted' | null = null;
      let exitCode: number | null = null;
      let signal: string | null = null;
      let termTimer: NodeJS.Timeout | undefined;
      let killTimer: NodeJS.Timeout | undefined;
      let closeTimer: NodeJS.Timeout | undefined;
      let child: ChildProcess | undefined;

      const clearTimers = (): void => {
        clearTimeout(termTimer);
        clearTimeout(killTimer);
        clearTimeout(closeTimer);
      };

      // POSIX: signal the whole process group (the child is a group leader via `detached`),
      // so grandchildren like `npm run` → sh → node are stopped too. Windows: direct child only.
      const sendSignal = (sig: NodeJS.Signals): void => {
        if (!child) return;
        if (IS_WINDOWS) {
          try {
            child.kill(sig);
          } catch {
            // already gone
          }
          return;
        }
        if (child.pid === undefined) return;
        try {
          process.kill(-child.pid, sig);
        } catch {
          // ESRCH: the group is already gone
        }
      };

      // Shared stop path for timeout and abort: SIGTERM to the group, SIGKILL after a grace period.
      const stop = (reason: 'timeout' | 'aborted'): void => {
        if (settled || stopReason) return;
        stopReason = reason;
        clearTimeout(termTimer);
        sendSignal('SIGTERM');
        const grace = opts.killGraceMs ?? (reason === 'aborted' ? ABORT_KILL_GRACE_MS : DEFAULT_KILL_GRACE_MS);
        killTimer = setTimeout(() => sendSignal('SIGKILL'), grace);
      };

      const onAbort = (): void => stop('aborted');

      const settle = (result: DeployResult): void => {
        if (settled) return;
        settled = true;
        clearTimers();
        opts.signal?.removeEventListener('abort', onAbort);
        // After a timeout or abort, make sure nothing from the group survives.
        if (stopReason) sendSignal('SIGKILL');
        resolve(result);
      };

      const outcome = (): DeployResult =>
        finish(stopReason ?? (exitCode === 0 ? 'success' : 'failed'), exitCode, signal);

      const emit = (stream: DeployStream) => (line: string): void => {
        if (!opts.onOutput) return;
        try {
          opts.onOutput(stream, line);
        } catch {
          // A failing output callback must not break the deploy.
        }
      };

      try {
        child = spawn(config.command, config.args, {
          cwd: config.cwd,
          env,
          shell: false,
          stdio: ['ignore', 'pipe', 'pipe'],
          detached: !IS_WINDOWS,
          windowsHide: true,
        });
      } catch (err: unknown) {
        settle(finish('error', null, null, this.toSpawnError(err, config.command)));
        return;
      }

      const spawned = child;
      const outSplitter = createLineSplitter(emit('stdout'));
      const errSplitter = createLineSplitter(emit('stderr'));

      spawned.stdout?.setEncoding('utf8');
      spawned.stderr?.setEncoding('utf8');
      spawned.stdout?.on('data', (chunk: string) => outSplitter.push(chunk));
      spawned.stderr?.on('data', (chunk: string) => errSplitter.push(chunk));
      spawned.stdout?.on('end', () => outSplitter.flush());
      spawned.stderr?.on('end', () => errSplitter.flush());
      spawned.stdout?.on('error', () => undefined);
      spawned.stderr?.on('error', () => undefined);

      spawned.once('error', (err: Error) => {
        // Spawn failure (ENOENT, EACCES, ...) or a failed kill. Stop anything that did start.
        if (spawned.pid !== undefined && spawned.exitCode === null) sendSignal('SIGKILL');
        settle(finish('error', null, null, this.toSpawnError(err, config.command)));
      });

      spawned.once('exit', (code, sig) => {
        exitCode = code;
        signal = sig;
        clearTimeout(termTimer);
        // Background processes may still hold the pipes open; don't wait for them forever.
        closeTimer = setTimeout(() => {
          spawned.stdout?.destroy();
          spawned.stderr?.destroy();
          outSplitter.flush();
          errSplitter.flush();
          settle(outcome());
        }, CLOSE_GRACE_MS);
      });

      spawned.once('close', (code, sig) => {
        exitCode = code ?? exitCode;
        signal = sig ?? signal;
        settle(outcome());
      });

      termTimer = setTimeout(() => stop('timeout'), timeoutMs);

      if (opts.signal) {
        opts.signal.addEventListener('abort', onAbort, { once: true });
        if (opts.signal.aborted) stop('aborted');
      }
    });
  }
}

export const deployService = new DeployService();
