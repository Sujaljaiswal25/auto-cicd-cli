import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConfigService } from '../src/services/config.service.js';
import { ConfigError } from '../src/utils/errors.js';

describe('ConfigService', () => {
  let service: ConfigService;
  let tmpDir: string;

  beforeEach(() => {
    // Isolated stores: never touch the developer's real config/secrets.
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-cicd-test-'));
    service = new ConfigService({ cwd: tmpDir });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('should write config and secrets to separate files under the given cwd', () => {
    service.setUsername('testuser');
    service.saveCredentials({
      accessToken: 'gho_mock_token_123456',
      tokenType: 'bearer',
      scope: 'repo',
      createdAt: '2026-08-23T00:00:00.000Z',
    });

    const configFile = path.join(tmpDir, 'gh-webhook-cli-config', 'config.json');
    const secretsFile = path.join(tmpDir, 'gh-webhook-cli-secrets', 'config.json');
    expect(fs.existsSync(configFile)).toBe(true);
    expect(fs.existsSync(secretsFile)).toBe(true);

    const configRaw = fs.readFileSync(configFile, 'utf8');
    const secretsRaw = fs.readFileSync(secretsFile, 'utf8');
    expect(configRaw).toContain('testuser');
    expect(configRaw).not.toContain('gho_mock_token_123456');
    expect(secretsRaw).toContain('gho_mock_token_123456');
  });

  it('should save and retrieve non-sensitive configuration', () => {
    service.saveConfig({
      github: { username: 'testuser' },
      repository: { owner: 'testuser', name: 'demo-repo' },
    });

    const config = service.getConfig();
    expect(config.github?.username).toBe('testuser');
    expect(config.repository).toEqual({ owner: 'testuser', name: 'demo-repo' });
  });

  it('should isolate and manage secret access tokens', () => {
    service.saveCredentials({
      accessToken: 'gho_mock_token_123456',
      tokenType: 'bearer',
      scope: 'repo',
      createdAt: '2026-08-23T00:00:00.000Z',
    });

    const creds = service.getCredentials();
    expect(creds?.accessToken).toBe('gho_mock_token_123456');

    // Confirm that credentials are NOT in plain config store
    const config = service.getConfig();
    expect((config as Record<string, unknown>).accessToken).toBeUndefined();

    service.clearCredentials();
    expect(service.getCredentials()).toBeNull();
  });

  it('should update VPS host and route correctly', () => {
    service.setVPSHost('192.168.1.100');
    service.setWebhookRoute('github-webhook');

    const config = service.getConfig();
    expect(config.server?.host).toBe('192.168.1.100');
    expect(config.server?.route).toBe('/github-webhook');
  });

  describe('deploy config', () => {
    it('is undefined by default', () => {
      expect(service.getDeployConfig()).toBeUndefined();
    });

    it('round-trips with defaults applied', () => {
      const saved = service.setDeployConfig({ command: 'npm', args: ['run', 'deploy'] });
      expect(saved).toEqual({ command: 'npm', args: ['run', 'deploy'], timeoutSeconds: 600 });
      expect(service.getDeployConfig()).toEqual(saved);
    });

    it('replaces instead of merging (an omitted cwd is removed)', () => {
      service.setDeployConfig({ command: './deploy.sh', cwd: '/srv/app', timeoutSeconds: 900 });
      service.setDeployConfig({ command: 'npm', args: ['run', 'build'] });

      expect(service.getDeployConfig()).toEqual({ command: 'npm', args: ['run', 'build'], timeoutSeconds: 600 });
    });

    it('throws ConfigError on invalid input and keeps the previous deploy and other sections', () => {
      service.setVPSHost('10.0.0.1');
      const previous = service.setDeployConfig({ command: './deploy.sh', cwd: '/srv/app' });

      expect(() => service.setDeployConfig({ command: 'npm', cwd: 'relative/dir' })).toThrow(ConfigError);
      expect(() => service.setDeployConfig({ command: 'npm\nrm', args: [] })).toThrow(ConfigError);
      expect(() => service.setDeployConfig({ command: 'npm', timeoutSeconds: 5 })).toThrow(ConfigError);

      expect(service.getDeployConfig()).toEqual(previous);
      expect(service.getConfig().server?.host).toBe('10.0.0.1');
    });

    it('clearDeployConfig removes only deploy and reports whether it existed', () => {
      service.setVPSHost('10.0.0.1');
      service.setRepository({ owner: 'me', name: 'repo' });
      service.setDeployConfig({ command: 'npm' });

      expect(service.clearDeployConfig()).toBe(true);
      expect(service.getDeployConfig()).toBeUndefined();
      expect(service.getConfig().server?.host).toBe('10.0.0.1');
      expect(service.getConfig().repository).toEqual({ owner: 'me', name: 'repo' });

      expect(service.clearDeployConfig()).toBe(false);
    });

    it('is kept when other sections are updated', () => {
      const deploy = service.setDeployConfig({ command: 'npm', args: ['run', 'deploy'], cwd: '/srv/app' });
      service.setUsername('someone');
      service.setVPSHost('10.0.0.2');

      expect(service.getDeployConfig()).toEqual(deploy);
    });

    it('is stored in the config file, never in the secrets file', () => {
      service.setDeployConfig({ command: 'npm', args: ['run', 'deploy-marker'] });

      const configRaw = fs.readFileSync(path.join(tmpDir, 'gh-webhook-cli-config', 'config.json'), 'utf8');
      const secretsFile = path.join(tmpDir, 'gh-webhook-cli-secrets', 'config.json');
      expect(configRaw).toContain('deploy-marker');
      if (fs.existsSync(secretsFile)) {
        expect(fs.readFileSync(secretsFile, 'utf8')).not.toContain('deploy-marker');
      }
    });
  });
});
