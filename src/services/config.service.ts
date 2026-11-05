import { join } from 'node:path';
import Conf from 'conf';
import { CLIConfig, AuthCredentials, ServerConfig, RepositoryConfig, DeployConfig } from '../types/index.js';
import { cliConfigSchema, deployConfigSchema, DeployConfigInput } from '../config/schema.js';
import { ConfigError } from '../utils/errors.js';
import { normalizeRoute } from '../utils/url.js';

const CONFIG_NAME = 'gh-webhook-cli-config';
const SECRETS_NAME = 'gh-webhook-cli-secrets';

export interface ConfigServiceOptions {
  /**
   * Base directory for the stores. Each store gets its own subdirectory so
   * config and secrets never share a file. Omit to use the default OS location.
   */
  cwd?: string;
}

export class ConfigService {
  private configStore: Conf<Record<string, unknown>>;
  private secretsStore: Conf<Record<string, unknown>>;

  constructor(options: ConfigServiceOptions = {}) {
    this.configStore = new Conf({
      projectName: CONFIG_NAME,
      configFileMode: 0o600,
      ...(options.cwd ? { cwd: join(options.cwd, CONFIG_NAME) } : {}),
    });

    this.secretsStore = new Conf({
      projectName: SECRETS_NAME,
      configFileMode: 0o600,
      ...(options.cwd ? { cwd: join(options.cwd, SECRETS_NAME) } : {}),
    });
  }

  public getConfig(): CLIConfig {
    const raw = this.configStore.store;
    const parseResult = cliConfigSchema.safeParse(raw);
    if (!parseResult.success) {
      return {};
    }
    return parseResult.data as CLIConfig;
  }

  public saveConfig(newConfig: Partial<CLIConfig>): CLIConfig {
    const current = this.getConfig();
    const merged: CLIConfig = {
      ...current,
      ...newConfig,
      github: newConfig.github ? { ...current.github, ...newConfig.github } : current.github,
      repository: newConfig.repository ? { ...current.repository, ...newConfig.repository } : current.repository,
      server: newConfig.server ? { ...current.server, ...newConfig.server } : current.server,
      deploy: newConfig.deploy ? { ...current.deploy, ...newConfig.deploy } : current.deploy,
    };

    const parseResult = cliConfigSchema.safeParse(merged);
    if (!parseResult.success) {
      throw new ConfigError('Failed to save configuration: invalid schema format.');
    }

    this.configStore.store = parseResult.data as Record<string, unknown>;
    return parseResult.data as CLIConfig;
  }

  public getCredentials(): AuthCredentials | null {
    const accessToken = this.secretsStore.get('accessToken') as string | undefined;
    if (!accessToken) return null;

    return {
      accessToken,
      tokenType: (this.secretsStore.get('tokenType') as string) || 'bearer',
      scope: (this.secretsStore.get('scope') as string) || 'repo',
      createdAt: (this.secretsStore.get('createdAt') as string) || new Date().toISOString(),
    };
  }

  public saveCredentials(credentials: AuthCredentials): void {
    this.secretsStore.set('accessToken', credentials.accessToken);
    this.secretsStore.set('tokenType', credentials.tokenType || 'bearer');
    this.secretsStore.set('scope', credentials.scope || 'repo');
    this.secretsStore.set('createdAt', credentials.createdAt);
  }

  public clearCredentials(): void {
    this.secretsStore.delete('accessToken');
    this.secretsStore.delete('tokenType');
    this.secretsStore.delete('scope');
    this.secretsStore.delete('createdAt');
  }

  public getWebhookSecret(): string | undefined {
    return this.secretsStore.get('webhookSecret') as string | undefined;
  }

  public saveWebhookSecret(secret: string): void {
    this.secretsStore.set('webhookSecret', secret);
  }

  public clearWebhookSecret(): void {
    this.secretsStore.delete('webhookSecret');
  }

  public setVPSHost(host: string): ServerConfig {
    const config = this.getConfig();
    const currentServer: ServerConfig = config.server || {
      protocol: 'http',
      host: '',
      port: null,
      route: '/github-webhook',
    };

    currentServer.host = host.trim();
    this.saveConfig({ server: currentServer });
    return currentServer;
  }

  public setPort(port: number | null): ServerConfig {
    const config = this.getConfig();
    const currentServer: ServerConfig = config.server || {
      protocol: 'http',
      host: '',
      port: null,
      route: '/github-webhook',
    };

    currentServer.port = port;
    this.saveConfig({ server: currentServer });
    return currentServer;
  }

  public setWebhookRoute(route: string): ServerConfig {
    const config = this.getConfig();
    const currentServer: ServerConfig = config.server || {
      protocol: 'http',
      host: '',
      port: null,
      route: '/github-webhook',
    };

    currentServer.route = normalizeRoute(route);
    this.saveConfig({ server: currentServer });
    return currentServer;
  }

  public setRepository(repository: RepositoryConfig): void {
    this.saveConfig({ repository });
  }

  public setBranch(branch: string): RepositoryConfig {
    const config = this.getConfig();
    if (!config.repository) {
      throw new ConfigError('No repository configured. Run "auto-cicd-cli setup" or select a repository first.');
    }

    const repository: RepositoryConfig = { ...config.repository, branch };
    this.saveConfig({ repository });
    return repository;
  }

  /** Return the saved deploy configuration, or undefined if none is set. */
  public getDeployConfig(): DeployConfig | undefined {
    return this.getConfig().deploy;
  }

  /**
   * Replace (not merge) the deploy section. The full resulting config is validated
   * before a single write, so a failure leaves the previously saved config untouched.
   */
  public setDeployConfig(deploy: DeployConfigInput): DeployConfig {
    const deployResult = deployConfigSchema.safeParse(deploy);
    if (!deployResult.success) {
      const msg = deployResult.error.errors[0]?.message || 'invalid deploy configuration.';
      throw new ConfigError(`Failed to save deploy configuration: ${msg}`, [
        'Run `auto-cicd-cli config set-deploy --help` for usage.',
      ]);
    }

    const next: CLIConfig = { ...this.getConfig(), deploy: deployResult.data };
    const parseResult = cliConfigSchema.safeParse(next);
    if (!parseResult.success) {
      throw new ConfigError('Failed to save configuration: invalid schema format.');
    }

    this.configStore.store = parseResult.data as Record<string, unknown>;
    return deployResult.data;
  }

  /** Remove the deploy section. Returns true if one was configured. */
  public clearDeployConfig(): boolean {
    const existed = this.configStore.has('deploy');
    this.configStore.delete('deploy');
    return existed;
  }

  public setUsername(username: string): void {
    this.saveConfig({ github: { username } });
  }

  public clearAll(): void {
    this.configStore.clear();
    this.secretsStore.clear();
  }
}

export const configService = new ConfigService();
