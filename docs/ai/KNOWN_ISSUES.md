# Known Issues, Gotchas & Tech Debt

These are observed in the code as of v1.0.2. Don't "fix" them silently as part of an unrelated feature. Mention them, or fix them in a separate, clearly described change.

## Gotchas that will bite you

1. **Tests wipe real user config.** `tests/config.service.test.ts` calls `new ConfigService().clearAll()` against the real `gh-webhook-cli-config` / `gh-webhook-cli-secrets` stores. Running `npm test` logs the developer out and erases their saved repo and server settings. Fix idea: let `ConfigService` accept a `cwd` or `projectName` option and pass a temp dir in tests.
2. **Invalid stored config silently becomes `{}`.** `getConfig()` swallows schema failures. Any non-optional field added to `cliConfigSchema` effectively resets every existing user.
3. **`setPort` / `setRoute` on an empty config throw.** They build a default server with `host: ''`, which fails `hostSchema` inside `saveConfig`, so the user sees "Failed to save configuration: invalid schema format." The error doesn't tell them to run `set-ip` first.
7. **The webhook secret can be dropped on update.** `promptServerConfig()` clears the saved secret when the user declines. `updateWebhook` only sends `secret` when one is provided, and GitHub replaces `config` wholesale, so an update without a secret likely removes the secret on GitHub too.
8. **`serve`'s shutdown depends on `when-exit`'s behavior.** `serve` removes the SIGINT/SIGTERM listeners that `when-exit` (via `conf` → `atomically`) registers, because it re-sends the signal after cleanup (see ARCHITECTURE → Serve, step 6). **If `conf`, `atomically` or `when-exit` is upgraded, rerun the SIGINT/SIGTERM smoke test.** Check that the first Ctrl+C waits for a running deploy, the second aborts it, SIGTERM waits then exits 0, and an idle `serve` exits on one Ctrl+C.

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
- The deploy queue lives in memory. A pending or running deploy is lost when `serve` restarts or crashes, so redeliver the push from GitHub's Recent Deliveries.
- Deploy output is not persisted. It only goes to `serve`'s stdout, so capture it with your process manager or redirect it.
- Deploys run as the OS user running `serve`, with that user's full environment and permissions. There is no sandboxing or privilege drop.
- A third Ctrl+C (after the second one aborted the deploy) falls back to Node's default and terminates `serve` immediately. On POSIX the deploy runs in its own process group, so a deploy that is still shutting down can be left running as an orphan.
- Secrets are stored as plaintext JSON (only `0600` file mode, which doesn't apply on Windows). No OS keychain.
- `dev-receiver.ts` isn't bundled by tsup (only `src/index.ts` is an entry), but `tsc` still type-checks it.
- No CI config, linter, or formatter is set up in the repo.
