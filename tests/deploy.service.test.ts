import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deployService, RunDeployOptions, DeployStream } from '../src/services/deploy.service.js';
import { DeployError } from '../src/utils/errors.js';
import { DeployConfig } from '../src/types/index.js';

const IS_WINDOWS = process.platform === 'win32';
const NODE = process.execPath;
const SHA = '0123456789abcdef0123456789abcdef01234567';

/** Every pid a test child reports with a "PID:<n>" / "GRANDCHILD:<n>" line, killed in afterEach. */
const trackedPids = new Set<number>();

function killQuietly(pid: number): void {
  if (!IS_WINDOWS) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // not a group leader or already gone
    }
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // already gone
  }
}

afterEach(() => {
  for (const pid of trackedPids) killQuietly(pid);
  trackedPids.clear();
});

function nodeConfig(script: string, extraArgs: string[] = [], overrides: Partial<DeployConfig> = {}): DeployConfig {
  return { command: NODE, args: ['-e', script, ...extraArgs], timeoutSeconds: 600, ...overrides };
}

interface Captured {
  lines: { stream: DeployStream; line: string }[];
  stdout: () => string[];
  stderr: () => string[];
}

async function run(config: DeployConfig, overrides: Partial<RunDeployOptions> = {}) {
  const captured: Captured = {
    lines: [],
    stdout: () => captured.lines.filter((l) => l.stream === 'stdout').map((l) => l.line),
    stderr: () => captured.lines.filter((l) => l.stream === 'stderr').map((l) => l.line),
  };
  const result = await deployService.runDeploy({
    config,
    repo: 'me/repo',
    branch: 'main',
    commit: null,
    onOutput: (stream, line) => {
      captured.lines.push({ stream, line });
      const match = /^(?:PID|GRANDCHILD):(\d+)$/.exec(line);
      if (match) trackedPids.add(Number(match[1]));
    },
    ...overrides,
  });
  return { result, captured };
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitUntilDead(pid: number, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!isAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return !isAlive(pid);
}

describe('DeployService.runDeploy', { timeout: 20_000 }, () => {
  it('reports success for exit code 0 with timing info', async () => {
    const { result, captured } = await run(nodeConfig('console.log("deployed")'));
    expect(result.status).toBe('success');
    expect(result.exitCode).toBe(0);
    expect(result.signal).toBeNull();
    expect(result.error).toBeUndefined();
    expect(captured.stdout()).toEqual(['deployed']);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(Date.parse(result.finishedAt)).toBeGreaterThanOrEqual(Date.parse(result.startedAt));
  });

  it('reports failed for a non-zero exit code', async () => {
    const { result } = await run(nodeConfig('process.exit(3)'));
    expect(result.status).toBe('failed');
    expect(result.exitCode).toBe(3);
    expect(result.error).toBeUndefined();
  });

  it('captures stderr separately from stdout', async () => {
    const { result, captured } = await run(
      nodeConfig('console.log("out1"); console.error("err1"); console.error("err2"); console.log("out2")'),
    );
    expect(result.status).toBe('success');
    expect(captured.stdout()).toEqual(['out1', 'out2']);
    expect(captured.stderr()).toEqual(['err1', 'err2']);
  });

  it('joins partial chunks into whole lines and flushes the last partial line', async () => {
    const { captured } = await run(
      nodeConfig('process.stdout.write("hel"); setTimeout(() => process.stdout.write("lo\\nworld"), 150)'),
    );
    expect(captured.stdout()).toEqual(['hello', 'world']);
  });

  it('times out and stops the process', async () => {
    const { result } = await run(nodeConfig('console.log("PID:" + process.pid); setInterval(() => {}, 1000)'), {
      timeoutMs: 1500,
      killGraceMs: 500,
    });
    expect(result.status).toBe('timeout');
    expect(result.durationMs).toBeLessThan(10_000);
  });

  it('escalates to SIGKILL when SIGTERM is ignored', async () => {
    const { result, captured } = await run(
      nodeConfig('process.on("SIGTERM", () => {}); console.log("PID:" + process.pid); setInterval(() => {}, 1000)'),
      { timeoutMs: 1500, killGraceMs: 500 },
    );
    expect(result.status).toBe('timeout');
    if (!IS_WINDOWS) {
      expect(result.signal).toBe('SIGKILL');
    }
    const pid = Number(captured.stdout()[0]?.split(':')[1]);
    expect(await waitUntilDead(pid, 3000)).toBe(true);
  });

  it.skipIf(IS_WINDOWS)('kills grandchildren in the process group on timeout (POSIX)', async () => {
    const script = [
      'const { spawn } = require("node:child_process");',
      'const g = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: ["ignore", "inherit", "inherit"] });',
      'console.log("PID:" + process.pid);',
      'console.log("GRANDCHILD:" + g.pid);',
      'setInterval(() => {}, 1000);',
    ].join('\n');

    const { result, captured } = await run(nodeConfig(script), { timeoutMs: 1500, killGraceMs: 500 });

    expect(result.status).toBe('timeout');
    const grandchild = captured.stdout().find((l) => l.startsWith('GRANDCHILD:'));
    expect(grandchild).toBeDefined();
    const gpid = Number(grandchild!.split(':')[1]);
    expect(await waitUntilDead(gpid, 3000)).toBe(true);
    expect(() => process.kill(gpid, 0)).toThrow();
  });

  it('resolves with status error and a DeployError for a nonexistent command', async () => {
    const { result } = await run({ command: 'definitely-not-a-real-command-xyz', args: [], timeoutSeconds: 600 });
    expect(result.status).toBe('error');
    expect(result.exitCode).toBeNull();
    expect(result.error).toBeInstanceOf(DeployError);
    expect(result.error?.message).toContain('not found');
    expect(result.error?.suggestions.length).toBeGreaterThan(0);
  });

  it('resolves with status error for a nonexistent cwd', async () => {
    const missing = path.join(os.tmpdir(), `auto-cicd-missing-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const { result } = await run(nodeConfig('console.log("never")', [], { cwd: missing }));
    expect(result.status).toBe('error');
    expect(result.error).toBeInstanceOf(DeployError);
    expect(result.error?.message).toContain('Deploy directory does not exist');
  });

  it('runs in the configured cwd', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-cicd-deploy-'));
    try {
      const { captured } = await run(nodeConfig('console.log(process.cwd())', [], { cwd: dir }));
      expect(fs.realpathSync(captured.stdout()[0]!)).toBe(fs.realpathSync(dir));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('passes AUTO_CICD_* env vars to the child', async () => {
    const { captured } = await run(
      nodeConfig(
        'console.log(JSON.stringify({ r: process.env.AUTO_CICD_REPO, b: process.env.AUTO_CICD_BRANCH, c: process.env.AUTO_CICD_COMMIT }))',
      ),
      { repo: 'octo/app', branch: 'release', commit: SHA },
    );
    expect(JSON.parse(captured.stdout()[0]!)).toEqual({ r: 'octo/app', b: 'release', c: SHA });
  });

  it('omits AUTO_CICD_COMMIT when commit is null, even if inherited', async () => {
    const previous = process.env.AUTO_CICD_COMMIT;
    process.env.AUTO_CICD_COMMIT = 'stale-value';
    try {
      const { captured } = await run(nodeConfig('console.log(String("AUTO_CICD_COMMIT" in process.env))'));
      expect(captured.stdout()).toEqual(['false']);
    } finally {
      if (previous === undefined) delete process.env.AUTO_CICD_COMMIT;
      else process.env.AUTO_CICD_COMMIT = previous;
    }
  });

  it('passes shell metacharacters in env and args literally (no shell)', async () => {
    const branch = '; rm -rf /';
    const args = ['; rm -rf / && echo pwned', '$(whoami)', '`id`', '| cat /etc/passwd'];
    const { result, captured } = await run(
      nodeConfig(
        'console.log(JSON.stringify({ branch: process.env.AUTO_CICD_BRANCH, argv: process.argv.slice(1) }))',
        args,
      ),
      { branch },
    );
    expect(result.status).toBe('success');
    expect(JSON.parse(captured.stdout()[0]!)).toEqual({ branch, argv: args });
    expect(captured.lines.some((l) => l.line.includes('pwned') && !l.line.startsWith('{'))).toBe(false);
  });

  it('survives an onOutput callback that throws', async () => {
    const result = await deployService.runDeploy({
      config: nodeConfig('console.log("a"); console.error("b")'),
      repo: 'me/repo',
      branch: 'main',
      commit: null,
      onOutput: () => {
        throw new Error('boom');
      },
    });
    expect(result.status).toBe('success');
  });

  describe('abort', () => {
    const longRunning = 'console.log("PID:" + process.pid); setInterval(() => {}, 1000)';

    it('aborts a running deploy', async () => {
      const controller = new AbortController();
      const pending = run(nodeConfig(longRunning), {
        signal: controller.signal,
        killGraceMs: 500,
        onOutput: (_stream, line) => {
          const match = /^PID:(\d+)$/.exec(line);
          if (match) {
            trackedPids.add(Number(match[1]));
            controller.abort();
          }
        },
      });
      const { result } = await pending;
      expect(result.status).toBe('aborted');
      expect(result.durationMs).toBeLessThan(10_000);
      for (const pid of trackedPids) expect(await waitUntilDead(pid, 3000)).toBe(true);
    });

    it('does not start the command when aborted before start', async () => {
      const controller = new AbortController();
      controller.abort();
      const { result, captured } = await run(nodeConfig('console.log("STARTED")'), { signal: controller.signal });
      expect(result.status).toBe('aborted');
      expect(result.exitCode).toBeNull();
      expect(captured.lines).toEqual([]);
    });

    it('aborting after the deploy finished is a no-op', async () => {
      const controller = new AbortController();
      const { result } = await run(nodeConfig('console.log("done")'), { signal: controller.signal });
      expect(() => controller.abort()).not.toThrow();
      expect(result.status).toBe('success');
    });

    it('the first stop reason wins (timeout before abort stays timeout)', async () => {
      const controller = new AbortController();
      // SIGTERM is ignored, so after the 1.5 s timeout the child lives through the 1.5 s kill grace.
      // The abort at 2.2 s lands inside that window and must not change the outcome.
      const abortTimer = setTimeout(() => controller.abort(), 2200);
      try {
        const { result } = await run(
          nodeConfig('process.on("SIGTERM", () => {}); console.log("PID:" + process.pid); setInterval(() => {}, 1000)'),
          { signal: controller.signal, timeoutMs: 1500, killGraceMs: 1500 },
        );
        expect(result.status).toBe('timeout');
      } finally {
        clearTimeout(abortTimer);
      }
    });

    it('abort while a timeout is pending stays aborted', async () => {
      const controller = new AbortController();
      const pending = run(
        nodeConfig('process.on("SIGTERM", () => {}); console.log("PID:" + process.pid); setInterval(() => {}, 1000)'),
        {
          signal: controller.signal,
          timeoutMs: 1500,
          killGraceMs: 2500,
          onOutput: (_stream, line) => {
            const match = /^PID:(\d+)$/.exec(line);
            if (match) {
              trackedPids.add(Number(match[1]));
              controller.abort();
            }
          },
        },
      );
      const { result } = await pending;
      // the timeout fires during the kill grace period but must not change the outcome
      expect(result.status).toBe('aborted');
    });

    it.skipIf(IS_WINDOWS)('kills grandchildren in the process group on abort (POSIX)', async () => {
      const script = [
        'const { spawn } = require("node:child_process");',
        'const g = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: ["ignore", "inherit", "inherit"] });',
        'console.log("PID:" + process.pid);',
        'console.log("GRANDCHILD:" + g.pid);',
        'setInterval(() => {}, 1000);',
      ].join('\n');
      const controller = new AbortController();
      let grandchildPid: number | undefined;

      const { result } = await run(nodeConfig(script), {
        signal: controller.signal,
        killGraceMs: 500,
        onOutput: (_stream, line) => {
          const match = /^(PID|GRANDCHILD):(\d+)$/.exec(line);
          if (!match) return;
          trackedPids.add(Number(match[2]));
          if (match[1] === 'GRANDCHILD') {
            grandchildPid = Number(match[2]);
            controller.abort();
          }
        },
      });

      expect(result.status).toBe('aborted');
      expect(grandchildPid).toBeDefined();
      expect(await waitUntilDead(grandchildPid!, 3000)).toBe(true);
      expect(() => process.kill(grandchildPid!, 0)).toThrow();
    });

    it.skipIf(IS_WINDOWS)('escalates to SIGKILL when SIGTERM is ignored during abort (POSIX)', async () => {
      const controller = new AbortController();
      const { result } = await run(
        nodeConfig('process.on("SIGTERM", () => {}); console.log("PID:" + process.pid); setInterval(() => {}, 1000)'),
        {
          signal: controller.signal,
          killGraceMs: 500,
          onOutput: (_stream, line) => {
            const match = /^PID:(\d+)$/.exec(line);
            if (match) {
              trackedPids.add(Number(match[1]));
              controller.abort();
            }
          },
        },
      );
      expect(result.status).toBe('aborted');
      expect(result.signal).toBe('SIGKILL');
    });
  });

  it('never rejects, even on unexpected input', async () => {
    const result = await deployService.runDeploy({
      config: { command: NODE, args: ['a\0b'], timeoutSeconds: 600 },
      repo: 'me/repo',
      branch: 'main',
      commit: null,
    });
    expect(result.status).toBe('error');
    expect(result.error).toBeInstanceOf(DeployError);
    expect(result.error?.message).not.toContain('a\0b');
  });
});
