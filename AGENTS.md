# AGENTS.md — Trustworthy & Ethical Assurance Platform

Read this file before working in the repository.
It holds the shared conventions for every coding agent; `CLAUDE.md` imports it rather than duplicating it.
Where this file and the code disagree, check the code and fix whichever is wrong; neither wins by default.

## Project and map

TEA helps multi-stakeholder teams build, share and publish graphical assurance cases: structured arguments and evidence about trustworthy and ethical technology.
The application and its Fumadocs documentation share one Next.js App Router project.
The stack is Next.js 16, React 19, TypeScript, PostgreSQL, Prisma 7, NextAuth 4, Tailwind 4, React Flow and Zustand.
The Django backend was removed in December 2025; everything is TypeScript.
Use `package.json` and `bun.lock` for exact dependency versions.
Next.js ships documentation matched to the installed version in `node_modules/next/dist/docs/`; read the relevant guide before using an API you are not sure of.

| Environment | URL |
|---|---|
| Local | `http://localhost:3000` |
| Staging | `https://staging-assuranceplatform.azurewebsites.net` |
| Production | `https://assuranceplatform.turing.ac.uk`; `https://assuranceplatform.azurewebsites.net` still answers API calls and health checks |

- `app/`: pages, layouts and API routes; `actions/`: internal UI server actions.
- `lib/schemas/`: Zod input schemas; `lib/services/`: business logic and database operations.
- `lib/api-response.ts`, `lib/errors.ts`, `types/service.ts`: response and error contracts.
- `lib/auth/`: session validation, API tokens, client-IP extraction, token encryption.
- `lib/logger.ts`: the structured logger.
- `lib/plugins/`: the plugin manifest, slot registries, client bootstrap and the `tea.health` and `tea.assistant` plugins.
- `components/ui/`: the existing Radix primitives; `components/ui-next/`: shadcn's Base UI components, as its installer writes them; `components/tea-ui/`: TEA's own wrappers.
- `components/cases/` and `components/shared/nodes/`: case canvas UI.
- `store/`: canvas and history state (Zustand); `hooks/` and `providers/`: UI state and context.
- `prisma/`: schema, reviewed migrations and the development seed; `src/generated/prisma/`: generated client, untracked, never edit by hand.
- `content/`: MDX documentation and curriculum; `docs/`: the database DBML and accepted-limitations specs (design records live outside the repo).
- `src/__tests__/integration/`: database and API tests; colocated `*.test.ts(x)`: unit and component tests; `e2e/`: Playwright journeys.
- `lint-rules/`: GritQL rules for Biome; `patches/`: package patches applied at install.

The `@/` import alias points to the repository root, not `src/`.

## Install and run

Use Bun to install packages and run scripts.
CI installs the Bun version named in `packageManager` in `package.json`; Bun does not enforce that locally, so use the same version.
Bun installs with the isolated layout (`bunfig.toml`), so a package can import only what it declares.
Bun will not choose a package version published under 7 days ago when it installs, adds or updates packages (`minimumReleaseAge` in `bunfig.toml`); versions already in `bun.lock` install as committed.
`bun x` does not read that setting; it applies the rule only when given `--minimum-release-age <seconds>`.
For an urgent security fix, pass `--minimum-release-age 0` on that one command and say so in the pull request.
Node runs the tests, the build and the app: run scripts with `bun run <script>` and installed tools with `bun run <tool>`, and never pass `--bun`.
`bun test` starts Bun's own test runner, not Vitest; use `bun run test:unit` or `bun run test:integration`.
Build, test and Docker use Node 20; the release and structural-quality jobs use Node 22.
Use Node 20 to reproduce the build and test environment.
Run commands from the repository root.

Have the maintainer provision local environment values before starting; copy `.env.example` as the starting point.
Docker Compose reads `.env`; the Prisma CLI reads `.env` through `dotenv`; Next.js also reads `.env.local`.
Do not assume Next.js environment loading applies to Prisma CLI commands.
For host development, `DATABASE_URL` must address the local Postgres port; the Compose app addresses the `postgres` service instead.
Never print credentials, and never commit local environment files.

Host development against Docker Postgres:

    bun install --frozen-lockfile
    docker compose -f docker-compose.local.yml up -d postgres
    bun run prisma generate
    bun run prisma migrate deploy
    bun run dev

The app is at `http://localhost:3000`; the dev database is exposed on port 5432.
With `SEED_USER_PASSWORD` provisioned, seed via `bun run tsx prisma/seed/dev-seed.ts`.
Seed users are `chris`, `alice`, `bob` and `charlie`; alice and bob share Test Team, charlie is an external viewer.
To see the first-visit tours locally, register a new user, or run `UPDATE users SET completed_tours = '{}' WHERE username = 'chris'` on the dev database and reload.
Seed users have every tour marked complete, because the end-to-end tests depend on it.
For LAN review, `next dev` blocks cross-origin HMR and static-chunk requests by default; set `NEXT_DEV_ALLOWED_ORIGINS` (comma-separated hosts, no protocol) to the reviewer's address before starting the server.

The full local stack starts with `docker compose -f docker-compose.local.yml up -d --build`.
Its app command applies migrations, seeds, and starts in production mode; use host `bun run dev` for hot reload.
The image bakes source and dependencies in at build time, so `--build` alone picks up changes.
Never use `docker compose down -v`: it destroys the dev database volume.

`bun run build` creates a standalone Next.js build.
`bun run start` runs `node server.js` and assumes the packaged standalone layout; it is not a repository-root preview command.
CI starts `.next/standalone/server.js` with Node or Bun, as `TEA_SERVER_RUNTIME` says, after copying `public/` and `.next/static/` into the standalone tree; Docker packages the same layout.
The standalone server runs on Node or on Bun; the build, the tests and the tools always run on Node.
`TEA_SERVER_RUNTIME` (`node` by default, or `bun`) picks the runtime that starts it in `playwright.config.ts`, the page check in CI and `scripts/serve-production-build.sh`; CI runs the browser tests and the page check on both.
The Docker build argument `RUNTIME` (`node` by default, or `bun`) picks the image: `docker build .` runs `node server.js` on Node, and `docker build --build-arg RUNTIME=bun .` runs `bun server.js` on Bun with no Node in the image.
Application code must run on both, so the `Bun` global and `bun:` imports are refused by Biome in application folders.

## Server architecture and permissions

Follow the layered slice: `app/api/cases/[id]/information/route.ts`, `lib/schemas/case-information.ts`, `lib/services/case-information-service.ts`.
Routes and actions authenticate, validate and delegate; services own business logic and case permission checks.
Keep application Prisma access in services and `lib/prisma.ts`; never add it to routes, actions, components or hooks.
Database setup, seed and test infrastructure necessarily access the database directly.

- Validate mutations with Zod schemas in `lib/schemas/`; share primitives through `base.ts` and exports through `index.ts`.
  Infer types from schemas rather than duplicating them; put trimming and coercion in the schema.
  Zod is the only validation library; do not introduce ajv.
- Services return `ServiceResult` from `types/service.ts` for expected failures; do not throw for normal business errors.
- Use `apiSuccess`, `apiError`, `apiErrorFromUnknown` and `serviceErrorToAppError` from `lib/api-response.ts` with errors from `lib/errors.ts`.
  Success returns the payload directly; do not add a `{ data: ... }` wrapper.
  SSE (`app/api/cases/[id]/events`), `app/api/health` and the NextAuth handlers have their own response contracts.
- Await dynamic route `params`.
- Session-authenticated API routes use `requireAuth()` (or `requireAuthSession()`) from `lib/api-response.ts`; actions use `validateSession()` from `lib/auth/validate-session.ts` and handle a missing session.
  Derive user identity from authentication, never from client-supplied user IDs.
- Read a client IP only through `extractClientIp` in `lib/auth/extract-client-ip.ts`.
  Never read `x-forwarded-for` or `x-real-ip` directly; both are attacker-controllable in this deployment.
  The helper returns `cf-connecting-ip` only when the connecting address is inside Cloudflare's published ranges (`lib/auth/cloudflare-ips.ts`) and the request's `x-origin-verify` header equals the `CLOUDFLARE_ORIGIN_SECRET` setting; with the setting unset or blank, `cf-connecting-ip` is never read.
  It counts an IPv6 visitor read from `cf-connecting-ip` by their /64 network; an IPv6 `x-client-ip` or `x-forwarded-for` address is used whole.
  Any other CDN or Front Door in front of App Service needs its trusted-hop policy revisited.
- Machine endpoints under `/api/machine/` use `requireApiToken` from `lib/auth/require-api-token.ts` with the scopes appropriate to the operation.
  Keep intentionally public routes and authentication-entry routes distinct from session-protected mutations.
- Check case access in services using `canAccessCase` and the helpers in `lib/permissions.ts`.
  Return the same error for a missing resource and an inaccessible one.
  Teams have roles (ADMIN, MEMBER); cases have permission levels (VIEW, COMMENT, EDIT, ADMIN).

API routes are the external integration surface; server actions are internal UI plumbing.
Regenerate the OpenAPI documentation with `bun run docs:generate` when changing documented routes.
A new or changed route needs its success answers in `scripts/openapi/operations.ts`, because the generator cannot state them.
A route that reads query parameters also needs an entry in `QUERY_PARAMETERS` in that file.
A route that reads a request body needs an entry in `REQUEST_BODIES` in `scripts/openapi/request-bodies.ts`, built from the Zod schema the route validates with.
`lib/__tests__/openapi-matches-routes.test.ts` fails when the description and the routes disagree.
Routes under `/api/public/` and anything in the published OpenAPI spec are semi-contractual: changes need care and removals need a `CHANGELOG.md` entry.

## Database changes

Create reviewed migrations manually: edit `prisma/schema.prisma`, then add `prisma/migrations/<timestamp>_description/migration.sql`.
Apply migrations with `bun run prisma migrate deploy`; regenerate the client with `bun run prisma generate`.
Do not use `prisma migrate dev`, `prisma db push` or `prisma db execute`; CI and Azure apply committed migration files only.
The Prisma CLI needs `DATABASE_URL` set, including for `generate`.
"Unknown argument" errors after a schema change mean the client needs regenerating.
Keep transactions short and make network calls outside them.

## Logging

No raw `console.*` in application code; Biome's `suspicious/noConsole` rule reports it as an error.
Use the logger in `lib/logger.ts`: one JSON line per entry on stdout, no vendor SDK, usable from server and browser code.
Do not import it, or anything that imports it (`lib/errors.ts`, `lib/api-response.ts`), from `proxy.ts`: the proxy runs on every matched request, and pulling `lib/errors.ts`'s chain in there (`lib/db-pool-config.ts`, which itself imports the logger) puts that cost on the request-hot path. This is a design rule, not a build-time check — no test catches a violation, so review it by eye.
Its sink (`setLogSink` / `resetLogSink`) is the seam a future OpenTelemetry bridge will use; nothing is wired to it yet, so do not import an OpenTelemetry or App Insights SDK.
Test files, `scripts/`, `prisma/seed/` and `e2e/` are exempt from the console rule because console output is their interface.
Keep secrets out of log entries.

## Client, plugins and documentation

- `components/ui/` holds the existing Radix components.
  Install new shadcn components in `components/ui-next/` with `bun run shadcn add <component>` from the repository root.
  Keep the Base UI components in the Nova style exactly as the installer writes them.
  Any hand edit under `components/ui-next/` or `components/ui/` is a breach.
  Put TEA's own wrappers in `components/tea-ui/`.
  Only these three folders may import Radix or Base UI behaviour packages.
- Modern Web Guidance guides TEA's own code; where TEA uses a shadcn component, the component as shadcn designed it wins.
  On a shadcn component, use classes only for placement (width, margins or position in a row or grid) or as shown in shadcn's documented recipe for that component.
  Do not override height, padding, colour, corners, rings, gaps or the alignment of its contents.
  Use the component's `size` and `variant` options or style an element of TEA's own.
  The reduced-motion rule in `app/styles/shadcn.css` is the one global rule over shadcn's components; it only removes their enter and exit animation for people who ask for reduced motion.
- Tailwind 4 theme tokens live in `app/globals.css`; there is no Tailwind config file.
  Use semantic colours such as `bg-background` and `text-foreground`; dark mode is class-based via next-themes.
- New shadcn files import `cn` from the `cn` package.
  In TEA's own code, merge classes with `cn()` from `@/lib/utils`, with the caller's `className` last.
  Use kebab-case filenames, PascalCase components and `{ComponentName}Props`.
- Keep components presentational; data access goes through routes and actions, and state through the existing Zustand stores and hooks.
  Do not add imports from `store/` into node components; that cycle is being inverted.
- Plugins: consult `lib/plugins/manifest.ts`, `lib/plugins/slots/`, `lib/plugins/bootstrap.ts` and the `tea.health` and `tea.assistant` implementations under `lib/plugins/health/` and `lib/plugins/assistant/` before changing extension behaviour.
  Keep plugin semantics out of core; register plugin UI through the slot registries and the client bootstrap.
  Disabling a plugin leaves its data stored; do not purge it as a side effect.
  Machine integrations under `/api/machine/` are distinct from in-process plugins.
- Check MDX and dynamic imports before deleting apparently unused curriculum or viewer components.
  Fallow cannot tell on its own that these components are dead.
- Use British English in prose, UI copy and new identifiers, preserving required external API spellings.
- Put each Markdown sentence on its own source line.

## Tests and quality checks

Run the checks relevant to the change, and report the commands, the results and anything not run:

    bun run lint
    bun run typecheck
    bun run test:unit
    bun run test:integration
    bun run test:e2e

`bun run format` applies Ultracite (Biome) fixes; review its diff.
TypeScript is strict: no `any`, no `@ts-ignore`, no unexplained casts in application code.
`biome.json` carries narrower exceptions for test files.

A source file may hold at most 500 lines, and a test file (`*.test.ts`, `*.test.tsx`, anything under `__tests__/`, and Playwright specs under `e2e/`) at most 1,500.
Lines are counted as Biome's `noExcessiveLinesPerFile` counts them: blank lines, comment lines and most lines inside JSX or multi-line strings do not count, so `bun run lint` is the measure.
Files over the limit today carry their own cap in `biome.json`, set at their size.
A file over the limit, or one that would grow past its cap, is split; a cap is never raised.
When a capped file shrinks, lower its cap to the new size in the same change, and delete the cap once the file is within the limit.
A cap moves with its file, at the same number, when the file is moved or renamed.

Use `test:unit` and `test:integration` explicitly: plain `bun run test` starts Vitest and does not mean all tiers.
Services and routes need integration tests against real Postgres using the factories in `src/__tests__/utils/prisma-factories.ts`; never mock the Prisma client.
Mock session authentication only at the boundary (`@/lib/auth/validate-session` in the existing route and action tests).

`bun run test:integration` needs its own Postgres, separate from dev's.
`docker-compose.local.yml` runs two: `postgres` (dev, port 5432, durable) and `postgres-test` (port 5433, `fsync=off`, tmpfs-backed, disposable).
Start it with `docker compose -f docker-compose.local.yml up -d postgres-test`; nothing else starts it.
The harness clones a migrated template into per-worker `tea_test_p<pid>_w<n>` databases, truncates application tables after each test and drops the worker databases at teardown.
It needs a role able to create and drop databases; `src/__tests__/scripts/test-db-config.ts` and `vitest.workspace.ts` hold the local defaults and CI overrides them.
Do not run two integration suites against the same Postgres instance.

Test secured operations across owner, direct and team permissions, no permission, unauthenticated and missing-resource cases.
Keep Playwright to the critical journeys: auth, case management, sharing, publishing.
Presentational component tests are optional; snapshot tests are not the convention.
Install the browser with `bun run playwright install chromium`.
Outside CI, `e2e/global-setup.ts` runs `prisma migrate reset --force` and reseeds the database that `DATABASE_URL` names in the shell running Playwright; it never reads `.env` for this.
It refuses to reset unless that database's name ends `_test` or `_e2e`, or `E2E_ALLOW_RESET=1` is set for a disposable database with another name.
For a disposable setup, start `postgres-test` (port 5433), create a database whose name ends `_e2e` in it, stop any server on port 3000 (or set `E2E_BASE_URL`), then run with `DATABASE_URL` set in the shell.
Playwright starts `bun run dev` locally or reuses a server on port 3000, so that server must use the intended test database too.
Set `E2E_BASE_URL` to point the suite at a server that is already running; with it set, Playwright neither starts nor stops a server itself.
Set `E2E_SKIP_DB_RESET=1` to skip global setup's reset and reseed.
The two switches are independent: setting `E2E_BASE_URL` alone does not stop the reset, because global setup still resets whatever `DATABASE_URL` points at in the shell running Playwright.
The test runner's own process also needs `DATABASE_URL` set to the target server's database, because some specs query the database directly.
For example: `DATABASE_URL=<test-db-url> E2E_BASE_URL=http://localhost:<port> E2E_SKIP_DB_RESET=1 SEED_USER_PASSWORD=<seed-password> bun run test:e2e`.

Structural quality is checked by fallow in CI's `structural-quality` job, against the per-analysis baselines (`.fallow-baseline.*.json`); findings introduced by the change fail the job.

## Workflow and known limits

Branch from `staging` using `feature/*` or `fix/*`; PRs target `staging`, and `staging` merges to `main` for production.
Use Conventional Commit subjects such as `feat: ...` or `fix: ...`; semantic-release derives releases from them on `main`.
Do not add AI attribution to commits or PRs.
Keep changes scoped; delete verified-dead code rather than deprecating it, and do not perform incidental cleanups.

`bun install` arms the hooks in `.githooks/` by setting `core.hooksPath`.
The pre-push hook regenerates the Prisma client, then runs lint and typecheck, on every push; CI remains authoritative and also runs the tests.
`.pre-commit-config.yaml` is for manual runs and pre-commit.ci; `pre-commit install` refuses to install while `core.hooksPath` is set.

Work is tracked in GitHub Issues.
The plugin system is real but partial: the manifest, slots and two official plugins (claim and evidence health, and the Case Assistant) exist; a marketplace does not.
Staging deploys and the staging reseed workflow share one concurrency queue (`staging-database`), so a deploy and a reseed never run at the same time.
Re-running an older Build run no longer rolls staging back, because its deploy is skipped as behind the running image; re-running the newest run still redeploys.
Recover a broken staging database with one manual run of the reseed workflow (`gh workflow run seed-staging.yml --ref staging`), then restart the staging app if its health check does not return 200 within a few minutes.
