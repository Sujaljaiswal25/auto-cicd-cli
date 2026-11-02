# Known Issues, Gotchas & Tech Debt

These are observed in the code as of v1.0.2. Don't "fix" them silently as part of an unrelated feature. Mention them, or fix them in a separate, clearly described change.

## Gotchas that will bite you

1. **Tests wipe real user config.** `tests/config.service.test.ts` calls `new ConfigService().clearAll()` against the real `gh-webhook-cli-config` / `gh-webhook-cli-secrets` stores. Running `npm test` logs the developer out and erases their saved repo and server settings. Fix idea: let `ConfigService` accept a `cwd` or `projectName` option and pass a temp dir in tests.
2. **Invalid stored config silently becomes `{}`.** `getConfig()` swallows schema failures. Any non-optional field added to `cliConfigSchema` effectively resets every existing user.
3. **`setPort` / `setRoute` on an empty config throw.** They build a default server with `host: ''`, which fails `hostSchema` inside `saveConfig`, so the user sees "Failed to save configuration: invalid schema format." The error doesn't tell them to run `set-ip` first.
4. **`serve` route matching is exact on `req.url`.** A query string (`/hook?x=1`) or a trailing slash gives a 404. The HTTP method isn't checked either, so `GET /route` is processed like a delivery.
5. **`serve` error handling differs from other commands.** It `throw`s `CLIError` instead of catching it, so the global `uncaughtException` handler in `index.ts` prints it and calls `process.exit(1)`. The `httpServer.once('error')` handler re-throws non-`EADDRINUSE` errors from inside an async callback.
6. **The EADDRINUSE handler kills whatever process holds the port**, and only retries once (`once`). That could be an unrelated service.
7. **The webhook secret can be dropped on update.** `promptServerConfig()` clears the saved secret when the user declines. `updateWebhook` only sends `secret` when one is provided, and GitHub replaces `config` wholesale, so an update without a secret likely removes the secret on GitHub too.

## Bugs / inconsistencies

- `src/index.ts` hardcodes `.version('1.0.0')`, while `package.json` is `1.0.2`. `--version` is wrong.
- `package.json` lists **itself** (`"auto-cicd-cli": "^1.0.0"`) as a dependency. It should be removed.
- `DEFAULT_CLIENT_ID` in `auth.service.ts` is GitHub CLI's public OAuth client ID (the comment says so), not a project-owned app.
- Setup wizard step numbers skip `2` when the user is already logged in (1 → 3 → 4 …).
- `setup.ts` dynamically imports `select` from `@inquirer/prompts` even though it's a static dependency elsewhere.
- In `setPortCommand`, `portSchema.safeParse(NaN)` already fails, so the `Number.isNaN` check is redundant.
- `README.md` shows an error format with a "Reason:" header that `logger.error` doesn't actually produce.
- `logout` reports success even when no credentials existed.

## Duplication (refactor candidates)

- The webhook create / duplicate-detect / keep-update-recreate flow is copy-pasted between `commands/setup.ts` and `commands/webhook.ts`. Only the summary printing differs.
- `verifySignature` is duplicated in `serve.ts` and `dev-receiver.ts`.
- `['push', 'pull_request']` is hardcoded in setup.ts, webhook.ts (×2 each), and as the default in webhook.service.ts (×2). There's no config for events.
- The default `ServerConfig` literal is repeated three times in `config.service.ts`.
- Octokit → `WebhookDetails` / `Repository` mapping is repeated across service methods.

## Limitations

- Repo listing fetches one page of 100 (no pagination). Users with more repos must use manual entry. The same applies to `listWebhooks`.
- `checkAdminPermissions` exists but no command calls it.
- `serve` is HTTP-only. HTTPS requires a reverse proxy.
- The "deploy" step is only a `console.log`. No script execution, no queueing, no logging to file.
- Secrets are stored as plaintext JSON (only `0600` file mode, which doesn't apply on Windows). No OS keychain.
- `dev-receiver.ts` isn't bundled by tsup (only `src/index.ts` is an entry), but `tsc` still type-checks it.
- No CI config, linter, or formatter is set up in the repo.
