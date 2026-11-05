import { existsSync, statSync } from 'node:fs';
import { configService } from '../services/config.service.js';
import { hostSchema, routeSchema, portSchema, branchSchema, deployConfigSchema } from '../config/schema.js';
import { buildWebhookUrl } from '../utils/url.js';
import { logger } from '../utils/logger.js';
import { CLIError } from '../utils/errors.js';

export async function setIpCommand(vpsIp: string): Promise<void> {
  try {
    const parseResult = hostSchema.safeParse(vpsIp);
    if (!parseResult.success) {
      const msg = parseResult.error.errors[0]?.message || 'Invalid VPS IP or domain.';
      throw new CLIError(`Invalid IP/domain "${vpsIp}": ${msg}`, [
        'Enter a valid IPv4 address (e.g. 123.45.67.89)',
        'Or a valid domain name (e.g. server.example.com)',
      ]);
    }

    const host = parseResult.data;
    const server = configService.setVPSHost(host);

    logger.success(`Saved VPS host: ${server.host}`);

    const webhookUrl = buildWebhookUrl(
      server.protocol,
      server.host,
      server.port,
      server.route
    );
    logger.info(`Updated generated Webhook URL: ${webhookUrl}`);
  } catch (err: unknown) {
    if (err instanceof CLIError) {
      logger.error(err);
    } else {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(`Failed to set VPS IP: ${msg}`);
    }
    process.exitCode = 1;
  }
}

export async function setPortCommand(portInput: string): Promise<void> {
  try {
    const trimmed = portInput.trim();
    let port: number | null = null;

    if (trimmed && trimmed.toLowerCase() !== 'none') {
      const num = Number(trimmed);
      const parseResult = portSchema.safeParse(num);
      if (!parseResult.success || Number.isNaN(num)) {
        const msg = parseResult.error?.errors[0]?.message || 'Invalid port number.';
        throw new CLIError(`Invalid port "${portInput}": ${msg}`, [
          'Enter a port number between 1 and 65535 (e.g. 3000).',
          'Pass "none" to clear a previously configured port and use the protocol default.',
        ]);
      }
      port = num;
    }

    const server = configService.setPort(port);

    logger.success(port === null ? 'Cleared custom port (using protocol default).' : `Saved port: ${server.port}`);

    if (server.host) {
      const webhookUrl = buildWebhookUrl(
        server.protocol,
        server.host,
        server.port,
        server.route
      );
      logger.info(`Updated generated Webhook URL: ${webhookUrl}`);
    }
  } catch (err: unknown) {
    if (err instanceof CLIError) {
      logger.error(err);
    } else {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(`Failed to set port: ${msg}`);
    }
    process.exitCode = 1;
  }
}

export async function setBranchCommand(branch: string): Promise<void> {
  try {
    const parseResult = branchSchema.safeParse(branch);
    if (!parseResult.success) {
      const msg = parseResult.error.errors[0]?.message || 'Invalid branch name.';
      throw new CLIError(`Invalid branch "${branch}": ${msg}`);
    }

    const repository = configService.setBranch(parseResult.data);
    logger.success(`Saved deploy branch: ${repository.branch}`);
  } catch (err: unknown) {
    if (err instanceof CLIError) {
      logger.error(err);
    } else {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(`Failed to set branch: ${msg}`);
    }
    process.exitCode = 1;
  }
}

export async function clearSecretCommand(): Promise<void> {
  configService.clearWebhookSecret();
  logger.success('Cleared saved webhook secret. Signatures will no longer be verified.');
}

const SET_DEPLOY_USAGE_HINT =
  'Put options first, then `--`, then the command and its args: `auto-cicd-cli config set-deploy --cwd /srv/app -- npm run build --prod`.';

function isDirectory(dir: string): boolean {
  try {
    return existsSync(dir) && statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

export async function setDeployCommand(
  command: string,
  args: string[],
  options: { cwd?: string; timeout?: string },
): Promise<void> {
  try {
    let timeoutSeconds: number | undefined;
    if (options.timeout !== undefined) {
      const trimmed = options.timeout.trim();
      if (!/^\d+$/.test(trimmed)) {
        throw new CLIError(`Invalid timeout "${options.timeout}": must be a whole number of seconds (10-3600).`, [
          'Example: `auto-cicd-cli config set-deploy --timeout 900 -- ./deploy.sh`',
        ]);
      }
      timeoutSeconds = Number(trimmed);
    }

    const parseResult = deployConfigSchema.safeParse({
      command,
      args: args ?? [],
      cwd: options.cwd,
      timeoutSeconds,
    });
    if (!parseResult.success) {
      const msg = parseResult.error.errors[0]?.message || 'Invalid deploy configuration.';
      throw new CLIError(`Invalid deploy configuration: ${msg}`, [SET_DEPLOY_USAGE_HINT]);
    }

    const input = parseResult.data;

    // A bare name with spaces was probably meant as command + args. Paths with spaces are fine.
    if (/\s/.test(input.command) && !/[\\/]/.test(input.command)) {
      const [first, ...rest] = input.command.split(/\s+/);
      logger.warn(
        `The deploy command "${input.command}" contains spaces. It is run directly, without a shell. ` +
          `Did you mean \`auto-cicd-cli config set-deploy -- ${first} ${rest.join(' ')}\`?`,
      );
    }

    if (input.cwd && !isDirectory(input.cwd)) {
      logger.warn(
        `Directory "${input.cwd}" does not exist on this machine. That's fine if it exists on the server where you run \`serve\`.`,
      );
    }

    const deploy = configService.setDeployConfig(input);

    logger.success(`Saved deploy command: ${deploy.command}`);
    logger.info(`Args:    ${JSON.stringify(deploy.args)}`);
    logger.info(`Cwd:     ${deploy.cwd ?? '(directory where `serve` is started)'}`);
    logger.info(`Timeout: ${deploy.timeoutSeconds}s`);
  } catch (err: unknown) {
    if (err instanceof CLIError) {
      logger.error(err);
    } else {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(`Failed to set deploy command: ${msg}`);
    }
    process.exitCode = 1;
  }
}

export async function clearDeployCommand(): Promise<void> {
  try {
    const existed = configService.clearDeployConfig();
    if (existed) {
      logger.success('Cleared deploy configuration.');
    } else {
      logger.info('No deploy command was configured. Nothing to clear.');
    }
  } catch (err: unknown) {
    if (err instanceof CLIError) {
      logger.error(err);
    } else {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(`Failed to clear deploy configuration: ${msg}`);
    }
    process.exitCode = 1;
  }
}

export async function setRouteCommand(route: string): Promise<void> {
  try {
    const parseResult = routeSchema.safeParse(route);
    if (!parseResult.success) {
      const msg = parseResult.error.errors[0]?.message || 'Invalid route format.';
      throw new CLIError(`Invalid route "${route}": ${msg}`, [
        'Specify a route path like "/github-webhook" or "github-webhook".',
      ]);
    }

    const normalizedRoute = parseResult.data;
    const server = configService.setWebhookRoute(normalizedRoute);

    logger.success(`Saved webhook route: ${server.route}`);

    if (server.host) {
      const webhookUrl = buildWebhookUrl(
        server.protocol,
        server.host,
        server.port,
        server.route
      );
      logger.info(`Updated generated Webhook URL: ${webhookUrl}`);
    }
  } catch (err: unknown) {
    if (err instanceof CLIError) {
      logger.error(err);
    } else {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(`Failed to set webhook route: ${msg}`);
    }
    process.exitCode = 1;
  }
}
