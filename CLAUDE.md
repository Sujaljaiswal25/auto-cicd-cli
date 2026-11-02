# CLAUDE.md

Guidance for AI coding agents working in this repository.

## What this project is

`auto-cicd-cli` is a Node.js + TypeScript CLI (published to npm) that:
1. Authenticates a user with GitHub via **OAuth Device Flow**.
2. Lets them pick a repository.
3. Collects VPS settings (host, protocol, port, route, optional secret) and builds a webhook URL.
4. Creates/updates/deletes a GitHub repo webhook (with duplicate detection).
5. Runs `serve`, an HTTP receiver on the VPS that verifies signatures and detects pushes to a deploy branch.
6. On a matching push, runs the deploy command saved with `config set-deploy`. It runs without a shell, through an in-memory queue (one running, at most one pending). Ctrl+C shuts down gracefully: the first waits for the running deploy, the second aborts it. If no deploy command is configured, `serve` only logs the push and a hint.

## Deeper context (read on demand)

| File | Read it when |
|------|--------------|
| [docs/ai/ARCHITECTURE.md](docs/ai/ARCHITECTURE.md) | You need the module map, command flows, config storage layout, or GitHub API usage |
| [docs/ai/CONVENTIONS.md](docs/ai/CONVENTIONS.md) | You're adding or changing a command, service, config field, or test |
| [docs/ai/KNOWN_ISSUES.md](docs/ai/KNOWN_ISSUES.md) | Before touching `serve`, config storage, tests, versioning, or webhook flows (lists existing bugs and gotchas) |

## Commands

Run from this directory (`auto-cicd-cli/`):

```bash
npm install
npm run dev -- <command> [args]   # run CLI from source via tsx, e.g. npm run dev -- status
npm run type-check                # tsc --noEmit (strict; covers src/ only, NOT tests/)
npm test                          # vitest run  ⚠ wipes your real local CLI config, see below
npm run build                     # tsup -> dist/index.js (ESM, node20, shebang banner)
npm run server                    # same as: npm run dev -- serve
npm run receiver                  # standalone debug receiver (src/dev-receiver.ts) on RECEIVER_PORT||4000
```

**Definition of done for any change:** `npm run type-check` passes, `npm test` passes, and new logic in `utils/` or `services/` has tests.

## Critical rules

- **ESM + NodeNext:** every relative import must end in `.js`, even from `.ts` files (`import { x } from '../utils/url.js'`). Leaving off the extension breaks the build.
- **Strict TS:** `noUnusedLocals`, `noUnusedParameters`, and `noImplicitReturns` are on. Don't leave unused imports.
- **Never print secrets.** Access tokens and webhook secrets must not appear in logs, errors, or output. Use `maskSecret()` from `utils/logger.ts` if you need to show one.
- **Secrets go in the secrets store, not the config store.** Use `configService.saveCredentials` and `saveWebhookSecret`. Never add tokens or secrets to `CLIConfig` or `cliConfigSchema`.
- **Validate all user input with Zod** schemas from `src/config/schema.ts`. Add new schemas there instead of inlining them.
- **Errors:** throw `CLIError` or a subclass from `utils/errors.ts` with actionable `suggestions`. Command handlers catch, call `logger.error(err)`, and set `process.exitCode = 1`. Don't call `process.exit()` inside commands.
- **Layering:** `commands/` (UI, prompts, output) → `services/` (GitHub API, persistence) → `utils/` and `config/` (pure helpers). Services must not prompt the user. Utils must not import services.
- **Services are singletons** exported as `export const xService = new XService()`. Tests mock them with `vi.spyOn`.
- **Register every new command in `src/index.ts`** and document it in `README.md` under "Commands Reference".
- **Config schema changes:** update all three together: `src/types/index.ts` (interface), `src/config/schema.ts` (Zod), and the merge logic in `ConfigService.saveConfig()` if you add a new top-level section. New fields should be `.optional()` so existing users' config still parses. `ConfigService.getConfig()` returns `{}` when stored data fails the schema, so a breaking schema change silently resets users' config.

## ⚠ Testing gotcha

`tests/config.service.test.ts` creates a real `ConfigService` and calls `clearAll()`. That **deletes the developer's real stored GitHub token and config** (it uses the same `conf` project names as the real CLI). After running tests you may need `npm run dev -- login` again. Don't write new tests that touch real stores. Mock `configService` instead, or fix the isolation first (see KNOWN_ISSUES.md).

## Git

- Default branch: `main`. Do feature work on a feature branch (the current one is `sujal-feature`).
- Commit style seen in history: `feat: ...`, `chor: ...` (sic), `update: ...`. Use conventional commits: `feat:`, `fix:`, `chore:`, `docs:`, `test:`.
- `package.json` `files` whitelists only `dist`, `README.md`, and `LICENSE` for npm, so `docs/` and this file never ship.
