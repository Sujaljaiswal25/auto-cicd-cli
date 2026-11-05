import { createServer } from 'node:http';
import chalk from 'chalk';
import { verifySignature } from './utils/signature.js';

const PORT = Number(process.env.RECEIVER_PORT) || 4000;
const SECRET = process.env.WEBHOOK_SECRET;

const server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    const rawBody = Buffer.concat(chunks);
    const body = rawBody.toString('utf8');
    const event = req.headers['x-github-event'] ?? '(no event header)';
    const delivery = req.headers['x-github-delivery'] ?? '(no delivery id)';
    const signature = req.headers['x-hub-signature-256'] as string | undefined;

    console.log('\n' + chalk.bold.blue(`--> ${req.method} ${req.url}`));
    console.log(chalk.dim(`    event: ${event}  delivery: ${delivery}`));

    if (SECRET) {
      const valid = verifySignature(rawBody, SECRET, signature);
      console.log(valid ? chalk.green('    signature: valid') : chalk.red('    signature: INVALID'));
    }

    try {
      console.log(JSON.stringify(JSON.parse(body), null, 2));
    } catch {
      console.log(body);
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
});

server.listen(PORT, () => {
  console.log(chalk.bold.green(`Webhook receiver listening on http://localhost:${PORT}`));
  console.log(chalk.dim('Waiting for GitHub events... (Ctrl+C to stop)'));
});
