import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import chalk from 'chalk';
import { configService } from '../services/config.service.js';
import { normalizeRoute } from '../utils/url.js';
import { CLIError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { verifySignature } from '../utils/signature.js';
import { isDeployablePush } from '../utils/push.js';
import { MAX_BODY_BYTES, exceedsContentLength, matchesRoute, toListenError } from '../utils/http.js';

interface ServeContext {
  route: string;
  secret: string | undefined;
  deployBranch: string;
}

export async function serveCommand(options: { port?: string }): Promise<void> {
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

    console.log(chalk.bold.magenta('\n🚀 Starting webhook server\n'));
    console.log(chalk.dim(`   route:  ${route}`));
    console.log(chalk.dim(`   port:   ${port}`));
    console.log(chalk.dim(`   branch: ${deployBranch} (push here runs the deploy script)`));
    console.log(chalk.dim(`   secret: ${secret ? 'configured' : 'not set (signatures will not be verified)'}\n`));

    const httpServer = createServer(createRequestHandler({ route, secret, deployBranch }));
    await listen(httpServer, port);

    // Errors after a successful start: report and shut down, never re-throw from a callback.
    httpServer.on('error', (err: Error) => {
      logger.error(`Webhook server error: ${err.message}`);
      process.exitCode = 1;
      httpServer.close();
    });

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
  console.log(chalk.red(`    internal error: ${msg}`));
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
      console.log(chalk.bold.blue(`\n--> ${req.method} ${req.url}`));

      if (req.method !== 'POST') {
        console.log(chalk.red(`    method ${req.method} not allowed`));
        sendJson(res, 405, { error: 'method not allowed' }, { Allow: 'POST' });
        req.resume();
        return;
      }

      if (!matchesRoute(req.url, ctx.route)) {
        console.log(chalk.red(`    no route configured for ${req.url}`));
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
        console.log(chalk.red(`    request error: ${err.message}`));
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
  const delivery = req.headers['x-github-delivery'] ?? '(no delivery id)';
  const signature = req.headers['x-hub-signature-256'] as string | undefined;

  console.log(chalk.dim(`    event: ${eventName ?? '(no event header)'}  delivery: ${delivery}`));

  if (ctx.secret) {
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
      console.log(chalk.bold.green(`\n>>> Push to '${ctx.deployBranch}' detected — deploy script hit!`));
    } else if (payload.ref === `refs/heads/${ctx.deployBranch}` && payload.deleted === true) {
      console.log(chalk.dim(`    deletion of '${ctx.deployBranch}' ignored`));
    } else {
      console.log(chalk.dim(`    push to '${pushedBranch}' ignored (watching '${ctx.deployBranch}')`));
    }
  }

  sendJson(res, 200, { ok: true });
}
