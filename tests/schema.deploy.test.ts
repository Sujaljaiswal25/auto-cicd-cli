import { describe, it, expect } from 'vitest';
import { cliConfigSchema, deployConfigSchema } from '../src/config/schema.js';

describe('deployConfigSchema', () => {
  it('accepts a full valid config', () => {
    const result = deployConfigSchema.safeParse({
      command: 'npm',
      args: ['run', 'deploy', '--prod'],
      cwd: '/srv/app',
      timeoutSeconds: 900,
    });
    expect(result.success).toBe(true);
    expect(result.success && result.data).toEqual({
      command: 'npm',
      args: ['run', 'deploy', '--prod'],
      cwd: '/srv/app',
      timeoutSeconds: 900,
    });
  });

  it('applies defaults for args and timeoutSeconds', () => {
    const result = deployConfigSchema.parse({ command: './deploy.sh' });
    expect(result).toEqual({ command: './deploy.sh', args: [], timeoutSeconds: 600 });
    expect(result.cwd).toBeUndefined();
  });

  it('trims the command', () => {
    expect(deployConfigSchema.parse({ command: '  npm  ' }).command).toBe('npm');
  });

  it('rejects an empty or whitespace-only command', () => {
    expect(deployConfigSchema.safeParse({ command: '' }).success).toBe(false);
    expect(deployConfigSchema.safeParse({ command: '   ' }).success).toBe(false);
  });

  it('rejects newline, carriage return and null byte in the command', () => {
    expect(deployConfigSchema.safeParse({ command: 'npm\nrm -rf /' }).success).toBe(false);
    expect(deployConfigSchema.safeParse({ command: 'npm\r' + 'x' }).success).toBe(false);
    expect(deployConfigSchema.safeParse({ command: 'npm\0' }).success).toBe(false);
  });

  it('rejects a null byte in args but allows newlines (no shell)', () => {
    expect(deployConfigSchema.safeParse({ command: 'npm', args: ['a\0b'] }).success).toBe(false);
    expect(deployConfigSchema.safeParse({ command: 'echo', args: ['line1\nline2'] }).success).toBe(true);
  });

  it('rejects non-string args', () => {
    expect(deployConfigSchema.safeParse({ command: 'npm', args: [1] }).success).toBe(false);
    expect(deployConfigSchema.safeParse({ command: 'npm', args: 'run build' }).success).toBe(false);
  });

  it('rejects a relative cwd', () => {
    for (const cwd of ['./app', 'app', '../srv/app', '']) {
      expect(deployConfigSchema.safeParse({ command: 'npm', cwd }).success).toBe(false);
    }
  });

  it('accepts POSIX and Windows absolute cwd', () => {
    for (const cwd of ['/srv/app', '/', 'C:\\app', 'D:/deploy', '\\\\server\\share\\app']) {
      expect(deployConfigSchema.safeParse({ command: 'npm', cwd }).success).toBe(true);
    }
  });

  it('enforces timeout bounds and integer seconds', () => {
    const t = (timeoutSeconds: unknown) => deployConfigSchema.safeParse({ command: 'npm', timeoutSeconds }).success;
    expect(t(9)).toBe(false);
    expect(t(10)).toBe(true);
    expect(t(3600)).toBe(true);
    expect(t(3601)).toBe(false);
    expect(t(60.5)).toBe(false);
    expect(t(Number.NaN)).toBe(false);
    expect(t('600')).toBe(false);
  });
});

describe('cliConfigSchema with deploy', () => {
  it('still parses an existing config without deploy', () => {
    const existing = {
      github: { username: 'me' },
      repository: { owner: 'me', name: 'repo', branch: 'main' },
      server: { protocol: 'http', host: '1.2.3.4', port: 3000, route: '/hook' },
    };
    const result = cliConfigSchema.safeParse(existing);
    expect(result.success).toBe(true);
    expect(result.success && result.data.deploy).toBeUndefined();
  });

  it('fills defaults for a stored partial deploy section', () => {
    const result = cliConfigSchema.parse({ deploy: { command: 'npm' } });
    expect(result.deploy).toEqual({ command: 'npm', args: [], timeoutSeconds: 600 });
  });

  it('rejects an invalid stored deploy section', () => {
    expect(cliConfigSchema.safeParse({ deploy: { command: 'npm', timeoutSeconds: 5 } }).success).toBe(false);
  });
});
