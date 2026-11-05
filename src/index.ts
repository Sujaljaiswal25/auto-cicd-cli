import { createRequire } from 'node:module';
import { Command } from 'commander';
import { loginCommand } from './commands/login.js';
import { logoutCommand } from './commands/logout.js';
import { statusCommand } from './commands/status.js';
import {
  setIpCommand,
  setRouteCommand,
  setPortCommand,
  clearSecretCommand,
  setBranchCommand,
  setDeployCommand,
  clearDeployCommand,
} from './commands/config.js';
import { webhookCreateCommand } from './commands/webhook.js';
import { setupCommand } from './commands/setup.js';
import { serveCommand, ServeOptions } from './commands/serve.js';
import { logger } from './utils/logger.js';
import { CLIError } from './utils/errors.js';

// '../package.json' resolves correctly from both src/index.ts (tsx) and dist/index.js (built).
const { version } = createRequire(import.meta.url)('../package.json') as { version: string };

const program = new Command();

program
  .name('auto-cicd-cli')
  .description('Production-ready CLI tool for GitHub authentication, repository webhook setup, and CI/CD pipeline management')
  .version(version);

// auto-cicd-cli login
program
  .command('login')
  .description('Authenticate with GitHub using OAuth Device Flow')
  .action(async () => {
    await loginCommand();
  });

// auto-cicd-cli setup
program
  .command('setup')
  .description('Run the complete interactive setup wizard')
  .action(async () => {
    await setupCommand();
  });

// auto-cicd-cli status
program
  .command('status')
  .description('Display authenticated user, selected repository, VPS configuration, and webhook status')
  .action(async () => {
    await statusCommand();
  });

// auto-cicd-cli logout
program
  .command('logout')
  .description('Remove locally stored authentication credentials securely')
  .action(async () => {
    await logoutCommand();
  });

// auto-cicd-cli serve
program
  .command('serve')
  .description('Start the webhook server that receives and logs GitHub events')
  .option('-p, --port <port>', 'Port to listen on (overrides saved config)')
  .option('--allow-unsigned', 'Run deploys for unsigned requests when no webhook secret is saved (unsafe)')
  .action(async (options: ServeOptions) => {
    await serveCommand(options);
  });

// auto-cicd-cli webhook group
const webhookGroup = program
  .command('webhook')
  .description('Manage GitHub repository webhooks');

webhookGroup
  .command('create')
  .description('Create or configure a GitHub webhook for a repository')
  .action(async () => {
    await webhookCreateCommand();
  });

// auto-cicd-cli config group
const configGroup = program
  .command('config')
  .description('Manage local CLI configuration');

configGroup
  .command('set-ip')
  .argument('<vps_ip>', 'VPS public IP address or domain name (e.g. 123.45.67.89 or server.example.com)')
  .description('Save the VPS public IP address or domain')
  .action(async (vpsIp: string) => {
    await setIpCommand(vpsIp);
  });

configGroup
  .command('clear-secret')
  .description('Remove the saved webhook secret (signatures will no longer be verified)')
  .action(async () => {
    await clearSecretCommand();
  });

configGroup
  .command('set-branch')
  .argument('<branch>', 'Branch name to trigger deploy script on push (e.g. main)')
  .description('Save the branch that push events must target to run the deploy script')
  .action(async (branch: string) => {
    await setBranchCommand(branch);
  });

configGroup
  .command('set-route')
  .argument('<route>', 'Webhook endpoint route path (e.g. /github-webhook)')
  .description('Save the webhook route path')
  .action(async (route: string) => {
    await setRouteCommand(route);
  });

configGroup
  .command('set-port')
  .argument('<port>', 'Custom port your server listens on (1-65535), or "none" to clear it')
  .description('Save a custom port for the webhook URL (needed when your server is not on the protocol default port)')
  .action(async (port: string) => {
    await setPortCommand(port);
  });

configGroup
  .command('set-deploy')
  .argument('<command>', 'Executable to run on deploy, without a shell (e.g. npm, ./deploy.sh)')
  .argument('[args...]', 'Arguments passed to the command (put -- before the command if any arg starts with a dash)')
  .option('--cwd <dir>', 'Absolute working directory for the deploy command')
  .option('--timeout <seconds>', 'Stop the deploy after this many seconds (10-3600, default 600)')
  .description('Save the command that runs when a push to the deploy branch is received')
  .addHelpText(
    'after',
    '\nOptions go before `--`, the command and its args after it:\n' +
      '  $ auto-cicd-cli config set-deploy --cwd /srv/app --timeout 900 -- npm run deploy --prod\n' +
      '  $ auto-cicd-cli config set-deploy ./deploy.sh\n',
  )
  .action(async (command: string, args: string[], options: { cwd?: string; timeout?: string }) => {
    await setDeployCommand(command, args, options);
  });

configGroup
  .command('clear-deploy')
  .description('Remove the saved deploy command')
  .action(async () => {
    await clearDeployCommand();
  });

// Global unhandled error handler
process.on('uncaughtException', (err) => {
  if (err instanceof CLIError) {
    logger.error(err);
  } else {
    logger.error(`Unexpected error: ${err.message}`);
  }
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  const message = reason instanceof Error ? reason.message : String(reason);
  logger.error(`Unhandled rejection: ${message}`);
  process.exit(1);
});

program.parseAsync(process.argv);
