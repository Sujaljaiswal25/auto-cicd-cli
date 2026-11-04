import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import chalk from 'chalk';
import { configService } from '../services/config.service.js';
import { normalizeRoute } from '../utils/url.js';
import { CLIError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { verifySignature } from '../utils/signature.js';
import { extractCommitSha, isDeployablePush } from '../utils/push.js';
import { MAX_BODY_BYTES, exceedsContentLength, matchesRoute, toListenError } from '../utils/http.js';
import { DeployQueue } from '../utils/deploy-queue.js';
import { decideDeployAuth, isSecretSet } from '../utils/deploy-auth.js';
import { sanitizeForLog } from '../utils/sanitize.js';
import { deployService, DeployResult } from '../services/deploy.service.js';
import { DeployConfig } from '../types/index.js';

const DELIVERY_ID_PATTERN = /^[0-9a-f-]{36}$/i;
const SET_DEPLOY_HINT = 'Run `auto-cicd-cli config set-deploy <command> [args...]` to run a command on push.';
const SET_SECRET_SUGGESTION = 'Run `auto-cicd-cli setup` (or `auto-cicd-cli webhook create`) to set a webhook secret.';
const ALLOW_UNSIGNED_SUGGESTION =
  'Or pass `--allow-unsigned` if you really want unauthenticated deploys (anyone who can reach the port can trigger them).';

export interface ServeOptions {
  port?: string;
  allowUnsigned?: boolean;
}

interface DeployJob {
  config: DeployConfig;
  repo: string;
  branch: string;
  commit: string | null;
  /** GitHub delivery id, only if it looks like a UUID. */
  delivery: string | undefined;
}

interface ServeContext {
  route: string;
  secret: string | undefined;
  deployBranch: string;
  repo: string;
  queue: DeployQueue<DeployJob>;
  isShuttingDown: () => boolean;
  allowUnsigned: boolean;
  /** Set after the first "webhook secret required" refusal, so later ones log a short line. */
  secretRequiredLogged: boolean;
}

export async function serveCommand(options: ServeOptions): Promise<void> {
  try {
    const config = configService.getConfig();
    const server = config.server;

    if (!server || !server.host) {
      throw new CLIError('No server configuration found.', [
        'Run `auto-cicd-cli setup` to configure your server.',
        'Or set the host directly with `auto-cicd-cli config set-ip <vps_ip>`.',
      ]);
    }

    const route = normalizeRoute(server.route);
    const secret = configService.getWebhookSecret();
    const port = Number(options.port) || server.port || (server.protocol === 'https' ? 443 : 80);
    const deployBranch = config.repository?.branch || 'main';
    const repo = config.repository ? `${config.repository.owner}/${config.repository.name}` : '';
    const deployConfig = configService.getDeployConfig();
    const allowUnsigned = options.allowUnsigned === true;

    const auth = decideDeployAuth({ deployConfigured: !!deployConfig, hasSecret: isSecretSet(secret), allowUnsigned });
    if (auth === 'secret-required') {
      throw new CLIError('A deploy command is configured but no webhook secret is saved.', [
        SET_SECRET_SUGGESTION,
        ALLOW_UNSIGNED_SUGGESTION,
      ]);
    }

    console.log(chalk.bold.magenta('\n🚀 Starting webhook server\n'));
    console.log(chalk.dim(`   route:  ${route}`));
    console.log(chalk.dim(`   port:   ${port}`));
    console.log(chalk.dim(`   branch: ${deployBranch} (push here runs the deploy command)`));
    console.log(chalk.dim(`   deploy: ${deployConfig ? deployConfig.command : 'not configured (run `auto-cicd-cli config set-deploy`)'}`));
    console.log(chalk.dim(`   secret: ${isSecretSet(secret) ? 'configured' : 'not set (signatures will not be verified)'}\n`));

    if (auth === 'unsigned-allowed') {
      console.log(chalk.bold.yellow('⚠  WARNING: --allow-unsigned is set and no webhook secret is saved.'));
      console.log(chalk.bold.yellow('⚠  Requests are NOT verified: anyone who can reach this port can trigger deploys.'));
      console.log(chalk.yellow(`   ${SET_SECRET_SUGGESTION}\n`));
    } else if (auth === 'unverified-no-deploy') {
      console.log(chalk.dim('   Requests are not verified (no webhook secret saved). No deploy command is configured.\n'));
    }

    // Shared by every deploy: a second Ctrl+C aborts whatever is running.
    const abortController = new AbortController();
    let shuttingDown = false;
    let runningJob: DeployJob | undefined;

    const queue = new DeployQueue<DeployJob>(
      async (job) => {
        runningJob = job;
        try {
          await runDeployJob(job, abortController.signal);
        } finally {
          runningJob = undefined;
        }
      },
      (err) => {
        const msg = err instanceof Error ? err.message : String(err);
        console.log(chalk.red(`    deploy crashed: ${msg}`));
      },
    );

    const httpServer = createServer(
      createRequestHandler({
        route,
        secret,
        deployBranch,
        repo,
        queue,
        isShuttingDown: () => shuttingDown,
        allowUnsigned,
        secretRequiredLogged: false,
      }),
    );
    await listen(httpServer, port);

    // Errors after a successful start: report and shut down, never re-throw from a callback.
    httpServer.on('error', (err: Error) => {
      logger.error(`Webhook server error: ${err.message}`);
      process.exitCode = 1;
      httpServer.close();
    });
    httpServer.on('close', () => console.log(chalk.dim('Webhook server stopped.')));

    // Graceful shutdown. The process ends by itself once the server is closed and no deploy runs.
    let signalCount = 0;
    const onSignal = (sig: NodeJS.Signals): void => {
      signalCount += 1;

      if (signalCount === 1) {
        shuttingDown = true;
        console.log(chalk.yellow(`\n${sig} received: shutting down. No new connections are accepted.`));
        const dropped = queue.clearPending();
        if (dropped) {
          console.log(chalk.yellow(`    dropped the pending deploy (${describeJob(dropped)})`));
        }
        queue.close();
        httpServer.close();
        httpServer.closeIdleConnections();

        if (queue.isRunning) {
          const timeout = runningJob ? ` (timeout ${runningJob.config.timeoutSeconds}s)` : '';
          console.log(chalk.yellow(`    Waiting for the running deploy to finish${timeout}.`));
          if (sig === 'SIGINT') console.log(chalk.yellow('    Press Ctrl+C again to abort it.'));
          void queue.whenIdle().then(() => console.log(chalk.dim('Deploy finished; exiting.')));
        }
        return;
      }

      console.log(chalk.red(`\n${sig} received again: aborting the running deploy...`));
      abortController.abort();
      httpServer.closeAllConnections();
      // A further Ctrl+C falls back to Node's default (immediate termination).
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
    };
    // Remove the SIGINT/SIGTERM listeners that exist before ours (exactly those, nothing else).
    // They come from `when-exit` (loaded via conf → atomically): after its cleanup it re-sends the
    // same signal to this process (`process.kill(process.pid, signal)`), which our handler would
    // count as a second Ctrl+C and abort the running deploy immediately. Its cleanup only removes
    // temp files of in-progress atomic config writes; serve only reads config, so nothing is lost.
    for (const sig of ['SIGINT', 'SIGTERM'] as const) {
      const preExisting = process.listeners(sig);
      for (const listener of preExisting) process.off(sig, listener);
    }
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);

    console.log(chalk.bold.green(`Webhook server listening on http://0.0.0.0:${port}${route}`));
    console.log(chalk.dim('Waiting for GitHub events... (Ctrl+C to stop)'));
  } catch (err: unknown) {
    if (err instanceof CLIError) {
      logger.error(err);
    } else {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(`Serve failed: ${msg}`);
    }
    process.exitCode = 1;
  }
}

/** Resolve once the server is listening; reject with a CLIError if it cannot bind. */
function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error): void => {
      server.off('listening', onListening);
      reject(toListenError(err, port));
    };
    const onListening = (): void => {
      server.off('error', onError);
      resolve();
    };

    server.once('error', onError);
    server.once('listening', onListening);
    try {
      server.listen(port);
    } catch (err: unknown) {
      server.off('error', onError);
      server.off('listening', onListening);
      reject(toListenError(err, port));
    }
  });
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

function sendInternalError(res: ServerResponse, err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  console.log(chalk.red(`    internal error: ${sanitizeForLog(msg)}`));
  if (!res.headersSent) {
    sendJson(res, 500, { error: 'internal error' });
  } else if (!res.writableEnded) {
    res.end();
  }
}

function rejectTooLarge(req: IncomingMessage, res: ServerResponse): void {
  console.log(chalk.red(`    body exceeds ${MAX_BODY_BYTES} bytes`));
  res.writeHead(413, { 'Content-Type': 'application/json', Connection: 'close' });
  // Destroy only after the 413 is flushed so the client actually receives it.
  res.end(JSON.stringify({ error: 'payload too large' }), () => req.destroy());
}

/** Order of checks: method → route → body (size limit) → signature → JSON → event. */
function createRequestHandler(ctx: ServeContext) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    try {
      // Everything request-derived is sanitized before printing: it is untrusted until verified.
      console.log(chalk.bold.blue(`\n--> ${sanitizeForLog(req.method)} ${sanitizeForLog(req.url)}`));

      // While shutting down, don't keep connections alive so the server can close quickly.
      if (ctx.isShuttingDown()) res.setHeader('Connection', 'close');

      if (req.method !== 'POST') {
        console.log(chalk.red(`    method ${sanitizeForLog(req.method)} not allowed`));
        sendJson(res, 405, { error: 'method not allowed' }, { Allow: 'POST' });
        req.resume();
        return;
      }

      if (!matchesRoute(req.url, ctx.route)) {
        console.log(chalk.red(`    no route configured for ${sanitizeForLog(req.url)}`));
        sendJson(res, 404, { error: 'not found' });
        req.resume();
        return;
      }

      if (exceedsContentLength(req.headers['content-length'], MAX_BODY_BYTES)) {
        rejectTooLarge(req, res);
        return;
      }

      const chunks: Buffer[] = [];
      let size = 0;
      let tooLarge = false;

      req.on('data', (chunk: Buffer) => {
        if (tooLarge) return;
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          tooLarge = true;
          chunks.length = 0;
          rejectTooLarge(req, res);
          return;
        }
        chunks.push(chunk);
      });

      req.on('error', (err: Error) => {
        console.log(chalk.red(`    request error: ${sanitizeForLog(err.message)}`));
      });

      req.on('end', () => {
        if (tooLarge) return;
        try {
          handleDelivery(req, res, Buffer.concat(chunks), ctx);
        } catch (err: unknown) {
          sendInternalError(res, err);
        }
      });
    } catch (err: unknown) {
      sendInternalError(res, err);
    }
  };
}

function handleDelivery(req: IncomingMessage, res: ServerResponse, rawBody: Buffer, ctx: ServeContext): void {
  const eventHeader = req.headers['x-github-event'];
  const eventName = typeof eventHeader === 'string' ? eventHeader : undefined;
  const deliveryHeader = req.headers['x-github-delivery'];
  const delivery =
    typeof deliveryHeader === 'string' && DELIVERY_ID_PATTERN.test(deliveryHeader) ? deliveryHeader : undefined;
  const signature = req.headers['x-hub-signature-256'] as string | undefined;

  const eventLabel = eventHeader === undefined ? '(no event header)' : sanitizeForLog(eventHeader) || '(empty)';
  console.log(chalk.dim(`    event: ${eventLabel}  delivery: ${sanitizeForLog(delivery ?? '(none)')}`));

  if (isSecretSet(ctx.secret)) {
    const valid = verifySignature(rawBody, ctx.secret, signature);
    console.log(valid ? chalk.green('    signature: valid') : chalk.red('    signature: INVALID'));
    if (!valid) {
      sendJson(res, 401, { error: 'invalid signature' });
      return;
    }
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody.toString('utf8'));
  } catch {
    console.log(chalk.red('    invalid JSON body (the webhook content type must be application/json)'));
    sendJson(res, 400, { error: 'invalid JSON' });
    return;
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    console.log(chalk.red('    expected a JSON object (the webhook content type must be application/json)'));
    sendJson(res, 400, { error: 'expected a JSON object' });
    return;
  }

  const payload = parsed as Record<string, unknown>;
  console.log(JSON.stringify(payload, null, 2));

  if (eventName === 'ping') {
    console.log(chalk.green('    ping received'));
    sendJson(res, 200, { ok: true, pong: true });
    return;
  }

  if (eventName === 'push' && typeof payload.ref === 'string') {
    const pushedBranch = payload.ref.replace('refs/heads/', '');
    if (isDeployablePush(eventName, payload, ctx.deployBranch)) {
      // Only reached after signature verification (when a secret is set) and JSON parsing.
      handleDeployablePush(res, payload, delivery, ctx);
      return;
    } else if (payload.ref === `refs/heads/${ctx.deployBranch}` && payload.deleted === true) {
      console.log(chalk.dim(`    deletion of '${ctx.deployBranch}' ignored`));
    } else {
      // Unverified when --allow-unsigned (or no secret) is in effect, so sanitize it.
      console.log(chalk.dim(`    push to '${sanitizeForLog(pushedBranch)}' ignored (watching '${ctx.deployBranch}')`));
    }
  }

  sendJson(res, 200, { ok: true });
}

function rejectShuttingDown(res: ServerResponse, branch: string): void {
  console.log(chalk.yellow(`    push to '${branch}' not deployed: server is shutting down (redeliver it from GitHub later)`));
  sendJson(res, 503, { error: 'shutting down' }, { Connection: 'close' });
}

function handleDeployablePush(
  res: ServerResponse,
  payload: Record<string, unknown>,
  delivery: string | undefined,
  ctx: ServeContext,
): void {
  console.log(chalk.bold.green(`\n>>> Push to '${ctx.deployBranch}' detected`));

  if (ctx.isShuttingDown()) {
    rejectShuttingDown(res, ctx.deployBranch);
    return;
  }

  // Read per push so `config set-deploy` takes effect without restarting serve.
  const deployConfig = configService.getDeployConfig();
  if (!deployConfig) {
    console.log(chalk.dim(`    no deploy command configured. ${SET_DEPLOY_HINT}`));
    sendJson(res, 200, { ok: true, deploy: 'not-configured' });
    return;
  }

  // The deploy config is read per push, so a deploy command added after startup is caught here.
  const auth = decideDeployAuth({
    deployConfigured: true,
    hasSecret: isSecretSet(ctx.secret),
    allowUnsigned: ctx.allowUnsigned,
  });
  if (auth === 'secret-required') {
    if (!ctx.secretRequiredLogged) {
      ctx.secretRequiredLogged = true;
      logger.error(
        'Deploy refused: a deploy command is configured but no webhook secret is saved. ' +
          'Set a secret (`auto-cicd-cli setup` or `webhook create`) and restart serve, or restart it with `--allow-unsigned`.',
      );
    } else {
      console.log(chalk.dim('    deploy refused: webhook secret required (see the first error above)'));
    }
    sendJson(res, 503, { error: 'webhook secret required' });
    return;
  }

  const job: DeployJob = {
    config: deployConfig,
    repo: ctx.repo,
    branch: ctx.deployBranch,
    commit: extractCommitSha(payload),
    delivery,
  };

  // The queue starts jobs asynchronously, so this response is written before the deploy starts.
  const result = ctx.queue.enqueue(job);
  if (result === 'closed') {
    rejectShuttingDown(res, ctx.deployBranch);
    return;
  }

  sendJson(res, 200, { ok: true, deploy: result === 'started' ? 'started' : 'queued' });

  if (result === 'queued') {
    console.log(chalk.dim('    deploy queued (another deploy is running)'));
  } else if (result === 'replaced-pending') {
    console.log(chalk.dim('    deploy queued (replaced an older pending deploy)'));
  }
}

function describeJob(job: DeployJob): string {
  const sha = job.commit ? job.commit.slice(0, 7) : 'unknown commit';
  return `${sha} on '${job.branch}'`;
}

function formatDuration(ms: number): string {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

async function runDeployJob(job: DeployJob, signal: AbortSignal): Promise<void> {
  const deliveryNote = job.delivery ? ` (delivery ${job.delivery})` : '';
  console.log(chalk.bold.magenta(`\n>>> Deploy started: ${describeJob(job)}${deliveryNote}`));

  const result = await deployService.runDeploy({
    config: job.config,
    repo: job.repo,
    branch: job.branch,
    commit: job.commit,
    signal,
    onOutput: (stream, line) => {
      console.log(stream === 'stderr' ? chalk.yellow(`[deploy] ${line}`) : chalk.dim(`[deploy] ${line}`));
    },
  });

  logDeployResult(job, result);
}

function logDeployResult(job: DeployJob, result: DeployResult): void {
  const signalPart = result.signal ? `, signal ${result.signal}` : '';
  const details = `exit ${result.exitCode ?? '-'}${signalPart}, ${formatDuration(result.durationMs)}`;

  switch (result.status) {
    case 'success':
      console.log(chalk.bold.green(`<<< Deploy succeeded (${details})`));
      break;
    case 'failed':
      logger.error(`Deploy failed (${details})`);
      break;
    case 'timeout':
      logger.error(`Deploy timed out after ${job.config.timeoutSeconds}s (${details})`);
      break;
    case 'aborted':
      console.log(chalk.bold.yellow(`<<< Deploy aborted (${details})`));
      break;
    case 'error':
      logger.error(result.error ?? `Deploy could not be started (${details})`);
      break;
  }
}
