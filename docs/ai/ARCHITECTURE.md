# Architecture

## Tech stack

| Concern | Library |
|---------|---------|
| CLI framework | `commander` v13 |
| Interactive prompts | `@inquirer/prompts` v7 (`input`, `select`, `confirm`, `password`) |
| GitHub auth | `@octokit/auth-oauth-device` (Device Flow) |
| GitHub API | `@octokit/rest` v21 |
| Persistence | `conf` v13 (JSON files in OS config dir) |
| Validation | `zod` v3 |
| Output | `chalk` v5, `ora` v8 spinners |
| Port recovery | `kill-port` (typed locally in `src/types/kill-port.d.ts`). Used only by `scripts/restart-receiver.mjs`, not by `serve` |
| Env | `dotenv` (loaded in `auth.service.ts` for `GITHUB_CLIENT_ID`) |
| Build / run / test | `tsup` (ESM bundle), `tsx` (dev), `vitest` |

Runtime: Node ≥ 20, `"type": "module"`.

## Directory map

```
auto-cicd-cli/
├── src/
│   ├── index.ts               Commander program: registers every command + global error handlers
│   ├── dev-receiver.ts        Standalone debug webhook receiver (not bundled, not part of the CLI; uses utils/signature.ts)
│   ├── commands/              One file per command. UI layer: prompts, spinners, printing
│   │   ├── login.ts           loginCommand
│   │   ├── logout.ts          logoutCommand
│   │   ├── setup.ts           setupCommand: full wizard (auth → repo → server → webhook)
│   │   ├── webhook.ts         webhookCreateCommand + shared prompts:
│   │   │                        promptRepositorySelection(), promptServerConfig()
│   │   ├── config.ts          setIp/setPort/setRoute/setBranch/clearSecret/setDeploy/clearDeploy commands
│   │   ├── status.ts          statusCommand: local config + remote webhook check
│   │   └── serve.ts           serveCommand: node:http receiver, HMAC verify, branch match, deploy queue, graceful shutdown
│   ├── services/              Business logic and I/O. Singletons. No prompts.
│   │   ├── auth.service.ts    Device Flow login, token verify, logout
│   │   ├── github.service.ts  getOctokit(), list/get repos, admin permission check
│   │   ├── webhook.service.ts list/find/create/update/delete repo webhooks
│   │   ├── config.service.ts  Two conf stores (config + secrets), typed getters/setters
│   │   └── deploy.service.ts  runDeploy(): spawn deploy command (no shell), stream lines, timeout/kill
│   ├── config/schema.ts       All Zod schemas (host, route, port, protocol, branch, server, repo, deploy, cliConfig)
│   ├── types/index.ts         Shared TS interfaces
│   └── utils/
│       ├── deploy-auth.ts     isSecretSet (the one secret truthiness check), decideDeployAuth (secret / --allow-unsigned policy)
│       ├── deploy-queue.ts    DeployQueue<T>: one running + one pending job (newer replaces pending)
│       ├── errors.ts          CLIError + GitHubAuthError, WebhookError, ValidationError, ConfigError, DeployError
│       ├── http.ts            serve helpers: matchesRoute, MAX_BODY_BYTES, exceedsContentLength, toListenError
│       ├── line-splitter.ts   createLineSplitter: stream chunks → lines (partial carry-over, 64 KB cap)
│       ├── logger.ts          logger.{info,success,warn,error,step,header,kv,list}, maskSecret()
│       ├── push.ts            isDeployablePush (branch match, not a deletion), extractCommitSha (40-hex, non-zero, else null)
│       ├── sanitize.ts        sanitizeForLog: strip ANSI/CSI (incl. U+009B)/OSC + control/format chars, one line, max 200 chars
│       ├── signature.ts       verifySignature: HMAC-SHA256 over raw bytes, timing-safe compare (serve + dev-receiver)
│       ├── url.ts             normalizeRoute, validateHost, buildWebhookUrl, isSecureUrl
│       └── validation.ts      inquirer validators + parseRepositoryString
├── tests/                     vitest specs (excluded from tsconfig)
├── scripts/restart-receiver.mjs   kills port then respawns dev-receiver
├── tsup.config.ts             entry src/index.ts → dist/index.js with #!/usr/bin/env node
└── package.json               bin: auto-cicd-cli → dist/index.js
```

## Dependency direction

```
index.ts ──► commands/* ──► services/* ──► config/schema.ts ──► utils/url.ts
                 │               │
                 └──► utils/* ◄──┘
```

- `webhook.service` depends on `github.service` (for `getOctokit()`), which depends on `config.service` (for the token).
- `auth.service` depends on `config.service`.
- `setup.ts` reuses `promptRepositorySelection` / `promptServerConfig` from `commands/webhook.ts`.

## CLI command tree

```
auto-cicd-cli
├── login                     authService.login()
├── logout                    authService.logout()
├── setup                     wizard (see flow below)
├── status                    prints config, checks remote webhook
├── serve [-p, --port <n>] [--allow-unsigned]    starts receiver
├── webhook
│   └── create                same flow as setup, slightly different output
└── config
    ├── set-ip <vps_ip>
    ├── set-port <port|none>
    ├── set-route <route>
    ├── set-branch <branch>   requires repository already configured
    ├── clear-secret
    ├── set-deploy <command> [args...] [--cwd <dir>] [--timeout <seconds>]
    │                         replaces the whole deploy section (options before `--`)
    └── clear-deploy
```

## Key flows

### Login (`auth.service.ts`)
1. `createOAuthDeviceAuth({ clientId, scopes: ['repo','read:user','admin:repo_hook'] })`
2. `onVerification` prints the URL and user code. The library polls until authorized.
3. The token is verified via `octokit.rest.users.getAuthenticated()`.
4. `configService.saveCredentials(...)` (secrets store) and `configService.setUsername(login)` (config store).
- Client ID: `process.env.GITHUB_CLIENT_ID`, falling back to the hardcoded `DEFAULT_CLIENT_ID`.
- `getAuthenticatedUser()` returns `null` (never throws) when there is no token or the token is invalid. It makes a live API call every time.

### Setup / webhook create (`setup.ts`, `webhook.ts`)
1. Ensure auth (login if `getAuthenticatedUser()` is null).
2. `promptRepositorySelection()`: lists up to 100 repos (single page, sorted by updated) plus a manual `owner/repo` option. Saves to config.
3. `promptServerConfig()`: host, protocol (warns on http), port, route, optional secret. Saves the server config. Saves the secret, or **clears** it if the user declines.
4. `buildWebhookUrl(protocol, host, port, route)`.
5. `webhookService.findWebhookByUrl()`: if a match exists, offers keep / update / delete & recreate.
6. `webhookService.createWebhook()` with events `['push','pull_request']`, `content_type: json`, `insecure_ssl: '1'` when the URL is http.

### Serve (`serve.ts`)
1. Reads `config.server` (a `CLIError` if no host) and `config.repository.branch` (default `'main'`). Uses the standard command pattern: catches errors, `logger.error(err)`, `process.exitCode = 1`. No throw, no `process.exit`.
2. Port precedence: `--port` → `server.port` → 443/80 based on protocol.
   - **Secret policy** (`decideDeployAuth` in `utils/deploy-auth.ts`, inputs `deployConfigured`, `hasSecret = isSecretSet(secret)`, `allowUnsigned`), checked before the banner and before listening:
     - `verified` (a secret is saved): normal operation.
     - `secret-required` (deploy command, no secret, no `--allow-unsigned`): throws a `CLIError` with suggestions (set a secret via `setup`/`webhook create`, or pass `--allow-unsigned`). The port is never opened, exit code 1.
     - `unsigned-allowed` (deploy command, no secret, `--allow-unsigned`): starts with a bold yellow warning.
     - `unverified-no-deploy` (no secret, no deploy command): starts with a dim "requests are not verified" line.
   - `isSecretSet` is plain truthiness (no trim). It is the same check that turns signature verification on, so the policy and verification can't disagree (a whitespace-only secret is "set" and is used for HMAC as is).
3. `node:http` server. Request-derived values (method, URL, `x-github-event`, delivery fallback, pushed branch name, request/internal error messages) are passed through `sanitizeForLog` (`utils/sanitize.ts`) before printing. The payload dump is `JSON.stringify`, which already escapes control characters. Checks run in this order for each request:
   - method is not `POST` → 405 with `Allow: POST`
   - `matchesRoute(req.url, route)` (`utils/http.ts`) is false → 404. It compares the pathname only, ignores the query, and allows one trailing slash.
   - body is larger than `MAX_BODY_BYTES` (5 MB) → 413, checked against `Content-Length` and while streaming. The request is destroyed after the response is flushed.
   - if a secret is configured: `verifySignature(rawBody, secret, header)` (`utils/signature.ts`) over the raw bytes, otherwise 401
   - JSON parse fails → 400. Valid JSON that is not an object → 400. The body is never printed for these.
   - `ping` → `200 {"ok":true,"pong":true}`
   - `push` where `isDeployablePush(...)` (`utils/push.ts`) is true. This is only reached after the signature check and JSON parse; nothing is queued from an unverified payload when a secret is set:
     - shutting down → `503 {"error":"shutting down"}` with `Connection: close` (redeliver from GitHub later)
     - no deploy config (`configService.getDeployConfig()`, read per push) → `200 {"ok":true,"deploy":"not-configured"}` plus a hint to run `config set-deploy`
     - deploy config present but `decideDeployAuth(...)` is `secret-required` (a deploy command was added after startup, no secret, no `--allow-unsigned`) → `503 {"error":"webhook secret required"}`, nothing is queued. The first refusal per process logs a full `logger.error` line; later ones log a short dim line. The secret is read once at startup, so saving one needs a restart.
     - otherwise it builds a job `{ config, repo, branch, commit: extractCommitSha(payload), delivery }` and calls `queue.enqueue(job)`, then responds `200 {"ok":true,"deploy":"started"|"queued"}` in the same tick. The queue starts jobs asynchronously, so the response is written before the deploy starts. The handler never waits for the deploy.
     - `delivery` (the `x-github-delivery` header) is only logged or stored when it matches `/^[0-9a-f-]{36}$/i`.
   - A deletion of the deploy branch, or a push to another branch, is logged as ignored.
   - responds `200 {"ok":true}`
   - Any unexpected exception in the handler → 500 (only if headers were not sent yet).
4. `listen()` is awaited. Bind errors go through `toListenError()` (EADDRINUSE → "Port N is already in use", EACCES → permission error) and are reported as `CLIError`. **No process is killed.** Errors after a successful start are logged, set `exitCode = 1`, and close the server.
5. **Deploy queue** (`utils/deploy-queue.ts`, `DeployQueue<T>`): one running job and at most one pending job. A newer push replaces the pending one (`'replaced-pending'`). The run function is passed in. Errors from it, or from the `onError` reporter, are caught, so they can never become unhandled rejections. `serve` logs:
   - `>>> Deploy started: <sha7> on '<branch>'`
   - each output line as `[deploy] …` (stderr in yellow)
   - a final line with status, exit code, signal and duration (failures in `logger.error` style)
6. **Shutdown** (`SIGINT`/`SIGTERM`, one shared counter):
   - **First signal:** stop accepting connections (`server.close()` and `closeIdleConnections()`), drop the pending deploy, `queue.close()`, and let the running deploy finish. For SIGINT only, it prints that a second Ctrl+C aborts. SIGTERM is bounded by the deploy's own timeout.
   - **Second signal:** `abortController.abort()` (shared by all jobs), `closeAllConnections()`, then remove the signal listeners. A third Ctrl+C then uses Node's default immediate termination.
   - **No `process.exit`.** The process ends by itself once the server is closed and the queue is idle. Exit code 0 after a graceful shutdown.
   - **Existing SIGINT/SIGTERM listeners are removed first.** Right before installing its own handler, `serve` takes a snapshot of the SIGINT/SIGTERM listeners already registered and removes exactly those. They come from `when-exit` (via `conf` → `atomically`), which re-sends the signal to the process after its cleanup. That echo would count as a second Ctrl+C and abort the deploy immediately. Its cleanup only deletes temp files from in-progress atomic config writes, and `serve` only reads config, so nothing is lost.
- The server listens on all interfaces. It speaks plain HTTP only, so `https` setups need a reverse proxy (nginx/caddy) in front.

### Deploy execution (`deploy.service.ts`)

`deployService.runDeploy({ config, repo, branch, commit, onOutput, signal? })` → `Promise<DeployResult>`. Called by `serve` through `DeployQueue`.

- **Never rejects.** Every outcome resolves to `{ status, exitCode, signal, durationMs, startedAt, finishedAt, error? }`.
  - `status` is `success` (exit 0), `failed` (non-zero exit or outside signal), `timeout`, `aborted`, or `error`.
  - **Abort:** `signal?: AbortSignal`. Aborted before start → `aborted` without spawning. Aborted while running → the same stop path as a timeout (SIGTERM to the group, SIGKILL after `ABORT_KILL_GRACE_MS` = 3 s). The first stop reason wins (timeout vs abort). Aborting after the deploy finished does nothing.
  - `error` is set only for `error`: the command couldn't be started, or something unexpected happened. It is a `DeployError` (a `CLIError` with suggestions).
- **`spawn(command, args, { shell: false, stdio: ['ignore','pipe','pipe'] })`.** Never `exec` or `shell: true`.
- **`cwd` is checked with `stat` before spawning.** A missing cwd would otherwise show up as `spawn <cmd> ENOENT`, which looks the same as "command not found".
- **Environment:** `{ ...process.env, AUTO_CICD_REPO, AUTO_CICD_BRANCH, AUTO_CICD_COMMIT }`. `AUTO_CICD_COMMIT` is set only when `commit` is not null, and an inherited value is removed. The env is never logged. Errors never include args or env.
- **Output:** stdout/stderr are decoded as UTF-8 and split into lines by `utils/line-splitter.ts`. Partial lines carry over between chunks, and lines are capped at 64 KB. Each line goes to `onOutput(stream, line)`. A throwing callback is ignored.
- **Timeout:** after `timeoutSeconds`, SIGTERM, then SIGKILL after 10 s. Both durations can be overridden internally via `timeoutMs`/`killGraceMs` (tests only; no CLI flag or config field). `killGraceMs` overrides the grace period for both timeout and abort.
  - **POSIX:** the child is spawned `detached`, so it leads its own process group, and signals go to the whole group (`process.kill(-pid)`). Grandchildren such as `npm run` → `sh` → `node` are stopped too. When a timed-out deploy finishes, the group gets a final SIGKILL.
  - **Windows:** `child.kill()` on the direct child only.
- **Background processes on success are left running.** The service resolves on `close`. If `exit` fired but the pipes are still held open (for example a backgrounded server), it waits 5 s, destroys the pipes and resolves.
- **Ctrl+C does not reach a running deploy directly.** It runs in its own process group on POSIX. `serve`'s SIGINT/SIGTERM handler is what stops it (see Serve, step 6).
  - **systemd:** stops the whole service cgroup, detached deploys included.
  - **pm2:** force-kills only `serve` after its `kill_timeout`, so a running deploy can be orphaned.

## Configuration storage (`config.service.ts`)

Two separate `conf` stores, both created with `configFileMode: 0o600`:

| Store | `projectName` | Contents |
|-------|---------------|----------|
| config | `gh-webhook-cli-config` | `{ github: {username}, repository: {owner,name,branch?}, server: {protocol,host,port,route}, deploy?: {command,args,cwd?,timeoutSeconds} }`, validated by `cliConfigSchema` |
| secrets | `gh-webhook-cli-secrets` | flat keys: `accessToken`, `tokenType`, `scope`, `createdAt`, `webhookSecret` |

File locations (`conf` default `<projectName>-nodejs`):
- Windows: `%APPDATA%\gh-webhook-cli-config-nodejs\Config\config.json` (same pattern for secrets)
- macOS: `~/Library/Preferences/gh-webhook-cli-config-nodejs/config.json`
- Linux: `~/.config/gh-webhook-cli-config-nodejs/config.json`

Behavior:
- `getConfig()` safe-parses the store and returns `{}` if invalid.
- `saveConfig(partial)` does a one-level-deep merge per section (`github`, `repository`, `server`, `deploy`), validates, then overwrites the whole store. It throws `ConfigError` if invalid.
- `deploy` is optional. Its schema (`deployConfigSchema`) applies defaults `args: []` and `timeoutSeconds: 600`. `command` is trimmed and non-empty, with no `\r`, `\n` or `\0`. `cwd` must be absolute by POSIX or Windows rules. `timeoutSeconds` is an integer from 10 to 3600.
- `setDeployConfig()` **replaces** the section (no merge). It validates the full resulting config and writes it once, so a failure leaves the stored config untouched. `clearDeployConfig()` deletes the key directly and returns whether one existed. `saveConfig` can't remove a section.
- Deploy args are plain config, not secrets. `status` prints them.
- `setVPSHost`, `setPort`, and `setWebhookRoute` create a default server `{protocol:'http', host:'', port:null, route:'/github-webhook'}` if none exists. Note: `host:''` fails `hostSchema`, so calling `setPort` or `setRoute` before `set-ip` on an empty config throws `ConfigError`.
- Secrets are stored in plaintext JSON. Only the file mode protects them, and that is a no-op on Windows.

## Webhook URL rules (`utils/url.ts`)
- `normalizeRoute`: trims, adds a leading `/`, strips one trailing `/`. Empty input becomes `/github-webhook`.
- `buildWebhookUrl`: wraps IPv6 in `[]` and omits the port when it is null, 80 (http), or 443 (https).
- `validateHost`: IPv4, IPv6, `localhost`, or FQDN regex (TLD must be ≥2 letters, so single-label hosts other than localhost fail).
- `findWebhookByUrl` compares URLs after trimming and stripping one trailing slash. The comparison is case-sensitive.

## GitHub API surface used

| Octokit call | Where |
|--------------|-------|
| `users.getAuthenticated` | auth.service `verifyToken` |
| `repos.listForAuthenticatedUser` (per_page 100, no pagination) | github.service |
| `repos.get` | github.service (`getRepository`, `checkAdminPermissions`, which is currently unused by commands) |
| `repos.listWebhooks` (per_page 100) | webhook.service |
| `repos.createWebhook` / `updateWebhook` / `deleteWebhook` | webhook.service |

Error mapping: HTTP status 403/404/422 on Octokit errors map to `WebhookError` with specific suggestions. Everything else gets a generic message.
