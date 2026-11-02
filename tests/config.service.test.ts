import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConfigService } from '../src/services/config.service.js';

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
});
