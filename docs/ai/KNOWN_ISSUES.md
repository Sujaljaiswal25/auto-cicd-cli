# Known Issues, Gotchas & Tech Debt

These are observed in the code as of v1.0.2. Don't "fix" them silently as part of an unrelated feature. Mention them, or fix them in a separate, clearly described change.

## Gotchas that will bite you

Numbers are stable IDs. Fixed items are removed, not renumbered.

2. **Invalid stored config silently becomes `{}`.** `getConfig()` swallows schema failures. Any non-optional field added to `cliConfigSchema` effectively resets every existing user.
3. **`setPort` / `setRoute` on an empty config throw.** They build a default server with `host: ''`, which fails `hostSchema` inside `saveConfig`, so the user sees "Failed to save configuration: invalid schema format." The error doesn't tell them to run `set-ip` first.
7. **The webhook secret can be dropped on update.** `promptServerConfig()` clears the saved secret when the user declines. `updateWebhook` only sends `secret` when one is provided, and GitHub replaces `config` wholesale, so an update without a secret likely removes the secret on GitHub too.
8. **`serve`'s shutdown depends on `when-exit`'s behavior.** `serve` removes the SIGINT/SIGTERM listeners that `when-exit` (via `conf` → `atomically`) registers, because it re-sends the signal after cleanup (see ARCHITECTURE → Serve, step 6). **If `conf`, `atomically` or `when-exit` is upgraded, rerun the SIGINT/SIGTERM smoke test.** Check that the first Ctrl+C waits for a running deploy, the second aborts it, SIGTERM waits then exits 0, and an idle `serve` exits on one Ctrl+C.

## Bugs / inconsistencies

- `DEFAULT_CLIENT_ID` in `auth.service.ts` is GitHub CLI's public OAuth client ID (the comment says so), not a project-owned app.
- Setup wizard step numbers skip `2` when the user is already logged in (1 → 3 → 4 …).
- `setup.ts` dynamically imports `select` from `@inquirer/prompts` even though it's a static dependency elsewhere.
- In `setPortCommand`, `portSchema.safeParse(NaN)` already fails, so the `Number.isNaN` check is redundant.
- `logout` reports success even when no credentials existed.

## Duplication (refactor candidates)

- The webhook create / duplicate-detect / keep-update-recreate flow is copy-pasted between `commands/setup.ts` and `commands/webhook.ts`. Only the summary printing differs.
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
- **`serve --allow-unsigned` lets anyone who can reach the port trigger a deploy.** Without a secret, `serve` refuses to run a deploy command (startup error, or `503` per push if the command was added later) unless `--allow-unsigned` is passed. With the flag it accepts unsigned requests and queues a deploy for any well-formed push to the deploy branch, with only a startup warning.
- **The webhook secret is read once at startup.** Saving or changing a secret while `serve` runs has no effect until it is restarted (pushes keep getting `503 webhook secret required` if there was none at startup).
- **A whitespace-only webhook secret counts as set.** `isSecretSet` is plain truthiness (no trim), matching how signature verification is enabled. Neither `setup` nor `serve` rejects such a secret.
- No deploy history or status endpoint. The only record of a deploy's result is the final status line on stdout.
- `AUTO_CICD_COMMIT` is unset when `after` in the payload isn't a 40-char lowercase hex SHA (or is all zeros). Scripts using `set -u` must write `${AUTO_CICD_COMMIT:-}`.
- `serve` prints every parsed payload to stdout (`JSON.stringify(payload)`). Payloads aren't secret, but they include repo, committer and commit details, so be careful where those logs end up.
- A third Ctrl+C (after the second one aborted the deploy) falls back to Node's default and terminates `serve` immediately. On POSIX the deploy runs in its own process group, so a deploy that is still shutting down can be left running as an orphan.
- Secrets are stored as plaintext JSON (only `0600` file mode, which doesn't apply on Windows). No OS keychain.
- `dev-receiver.ts` isn't bundled by tsup (only `src/index.ts` is an entry), but `tsc` still type-checks it.
- No CI config, linter, or formatter is set up in the repo.
