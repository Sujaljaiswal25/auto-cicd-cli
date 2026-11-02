# Conventions & Recipes

Follow the existing patterns below so new code looks like the rest of the codebase.

## Code style

- TypeScript strict, ESM, 2-space indent, single quotes, semicolons, trailing commas in multiline literals.
- Relative imports end in `.js`. Node built-ins use the `node:` prefix (`node:http`, `node:crypto`, `node:net`).
- Named exports everywhere. No default exports in `src/` (except the ambient `kill-port` module).
- Catch blocks type the error as `unknown` and narrow it: `const msg = err instanceof Error ? err.message : String(err);`
- Octokit error status: `const status = (err as { status?: number }).status;`
- JSDoc one-liners on public service methods and utils.
- Public class members are marked `public`. Private helpers are `private`.

## Recipe: add a new command

1. Create `src/commands/<name>.ts` exporting `async function <name>Command(...): Promise<void>`.
2. Use this body shape (copied from `config.ts` and `webhook.ts`):

   ```ts
   import { logger } from '../utils/logger.js';
   import { CLIError } from '../utils/errors.js';

   export async function fooCommand(arg: string): Promise<void> {
     try {
       // validate input with a Zod schema from config/schema.ts
       // call services
       logger.success('Done');
     } catch (err: unknown) {
       if (err instanceof CLIError) {
         logger.error(err);
       } else {
         const msg = err instanceof Error ? err.message : String(err);
         logger.error(`Foo failed: ${msg}`);
       }
       process.exitCode = 1;
     }
   }
   ```
3. Register it in `src/index.ts`. Put it at top level with `program.command(...)` or under an existing group (`webhookGroup`, `configGroup`). Follow the existing `.argument()`, `.option()`, `.description()`, and `.action(async (...) => { await fooCommand(...); })` style.
4. Add it to `README.md` → Commands Reference (and to the Project Architecture tree if you add a file).
5. If the command needs auth, reuse this pattern: `let user = await authService.getAuthenticatedUser(); if (!user) { user = (await authService.login()).user; }`

## Recipe: add a service

- Create `src/services/<name>.service.ts` with `export class XService { ... }` and `export const xService = new XService();`
- Get GitHub access through `githubService.getOctokit()`. Don't construct `Octokit` yourself (except in `auth.service`).
- Wrap API errors in the appropriate `CLIError` subclass, with 403/404/422-specific suggestions where relevant.
- No `@inquirer/prompts` and no `console.log` in services, except for the existing spinner usage in `auth.service.login()`.

## Recipe: add a config field

1. Add it to the interface in `src/types/index.ts` (`ServerConfig`, `RepositoryConfig`, `CLIConfig`, or a new section).
2. Add it to the matching Zod schema in `src/config/schema.ts` as **`.optional()`** (or with `.default()`) so existing stored configs still parse. A failing parse silently returns `{}`.
3. For a new top-level section, extend the per-section merge in `ConfigService.saveConfig()`.
4. Add a focused setter on `ConfigService` (pattern: `setBranch`), plus a `config set-<field>` command if users need to edit it.
5. Show it in `status.ts` if it's user-visible.
6. **Secrets never go here.** Add a get/save/clear trio on the secrets store instead (pattern: `getWebhookSecret` / `saveWebhookSecret` / `clearWebhookSecret`).

## Recipe: extend `serve`

- The request handler is a single closure in `serveCommand`. Put new logic after signature verification and payload parsing. Never act on an unverified payload when a secret is configured.
- If you add work that could be slow (spawning a deploy script, for example), respond to GitHub quickly (GitHub times out deliveries after ~10s). Kick off the work asynchronously and log the result.
- Any shell or process execution must not interpolate payload data (branch names, commit messages) into a shell string. Use `spawn`/`execFile` with an args array.
- Consider extracting pure pieces (signature verify, branch matching) into `utils/` so they can be unit tested. `verifySignature` is currently duplicated in `serve.ts` and `dev-receiver.ts`.

## Output conventions

- Use `logger.*` for status lines: `ℹ` info, `✓` success, `⚠` warn, `✗` error.
- Use `logger.step(n, msg)` for numbered wizard steps and `logger.header(title)` for a section banner.
- Use `ora` spinners around network calls (`spinner.succeed/fail/warn/stop`).
- Use direct `chalk` + `console.log` for custom layouts (status, summaries, serve logs).
- `logger.error(..., details)` prints details only when `process.env.DEBUG` is set.

## Testing

- Framework: vitest (`describe/it/expect/vi`). Tests live in `tests/*.test.ts` and import from `../src/...js`.
- Pure utils and schemas: plain input→output assertions (see `url.test.ts`, `validation.test.ts`).
- Services that hit GitHub: mock with `vi.spyOn(githubService, 'getOctokit').mockReturnValue({ rest: { repos: { ... vi.fn() } } } as unknown as ReturnType<typeof githubService.getOctokit>)` (see `webhook.service.test.ts`).
- **Config stores in tests are isolated.** To test `ConfigService` itself, use `new ConfigService({ cwd: tmpDir })` with a fresh `fs.mkdtempSync` dir, and remove it in `afterEach` (see `config.service.test.ts`). Never construct it without `cwd`, and never use the `configService` singleton for real reads or writes in tests: both would hit the developer's real config. For other code, mock `configService` methods with `vi.spyOn`. Because of this, `npm test` is safe to run.
- `tests/` is excluded from `tsconfig.json`, so `npm run type-check` won't catch type errors in tests. Vitest (esbuild) strips types without checking them.
- Commands are not unit-tested today. If you add testable logic, put it in a util or service and test it there.
