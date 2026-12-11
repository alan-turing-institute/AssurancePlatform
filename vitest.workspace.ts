import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { INTEGRATION_TEST_WORKER_COUNT } from "./src/__tests__/scripts/test-db-config";

/**
 * Vitest workspace configuration with two projects:
 * - unit: jsdom environment for component and utility tests
 * - integration: node environment for DB integration tests
 *
 * Run a specific project: bun x --no-install vitest --project integration --run
 */
export default defineConfig({
	plugins: [react()],
	test: {
		projects: [
			{
				// Unit tests — extends main vitest.config.ts (which uses setup/index.ts)
				extends: "./vitest.config.ts",
				test: {
					name: "unit",
					include: ["**/*.{test,spec}.{ts,tsx}"],
					exclude: [
						"node_modules/**",
						"src/__tests__/integration/**",
						"e2e/**",
						"tea-docs/**",
						".claude/**",
					],
				},
			},
			{
				// react() gives .tsx modules pulled into an integration test (e.g.
				// case-page-metadata.test.ts importing a page.tsx that transitively
				// imports client components) the same automatic JSX transform the
				// unit project gets via vitest.config.ts. Without it, JSX compiles
				// to the classic `React.createElement` runtime, which fails at
				// import time with "React is not defined" in any file that uses
				// JSX without importing React explicitly.
				plugins: [react()],
				resolve: {
					alias: {
						"@": path.resolve(import.meta.dirname, "./"),
						"@/components": path.resolve(import.meta.dirname, "./components"),
						"@/hooks": path.resolve(import.meta.dirname, "./hooks"),
						"@/lib": path.resolve(import.meta.dirname, "./lib"),
						"@/types": path.resolve(import.meta.dirname, "./types"),
						"@/actions": path.resolve(import.meta.dirname, "./actions"),
						"@/providers": path.resolve(import.meta.dirname, "./providers"),
						"@/app": path.resolve(import.meta.dirname, "./app"),
						"@/config": path.resolve(import.meta.dirname, "./config"),
						"@/store": path.resolve(import.meta.dirname, "./store"),
						"@/public": path.resolve(import.meta.dirname, "./public"),
						"@/src": path.resolve(import.meta.dirname, "./src"),
					},
				},
				test: {
					name: "integration",
					include: ["src/__tests__/integration/**/*.test.ts"],
					environment: "node",
					globals: true,
					setupFiles: ["./src/__tests__/setup.integration.tsx"],
					globalSetup: ["./src/__tests__/scripts/setup-test-db.ts"],
					testTimeout: 30_000,
					hookTimeout: 15_000,
					// codemirror-json-schema's ESM build omits file extensions on its
					// relative imports, which fails Node's native ESM resolver —
					// reachable here now that case-page-metadata.test.ts imports a
					// page.tsx that transitively imports it. Same workaround as
					// vitest.config.ts (the unit project).
					server: {
						deps: {
							inline: ["codemirror-json-schema"],
						},
					},
					pool: "forks",
					// vitest 4 replaced poolOptions.forks.maxForks with a single
					// maxWorkers option shared across pool types.
					maxWorkers: INTEGRATION_TEST_WORKER_COUNT,
					env: {
						// Fallback/admin connection only — each worker's setup file
						// (setup.integration.tsx) overrides DATABASE_URL to point at its
						// own throwaway `tea_test_w*` database before any test runs. Host/
						// port here just need to resolve to SOME Postgres server; the
						// pathname is discarded per-worker. Defaults to the dedicated
						// `postgres-test` container (docker-compose.local.yml, port 5433,
						// fsync=off) — CI overrides via DATABASE_URL_INTEGRATION_BASE
						// (the `integration` job in build.yaml) to keep using its own single
						// service container.
						DATABASE_URL:
							process.env.DATABASE_URL_INTEGRATION_BASE ??
							"postgresql://tea_user:tea_password@localhost:5433/tea_test",
						SKIP_ELEMENT_VALIDATION: "false",
						// Fixed, non-secret 32-byte test key so integration tests that
						// exercise lib/auth/token-encryption.ts's write paths (e.g.
						// google-drive-service.test.ts's token-refresh tests) don't
						// depend on a real TOKEN_ENCRYPTION_KEY being configured in this
						// environment. Individual tests that need to exercise the
						// key-absent path delete this from process.env themselves and
						// restore it afterwards.
						TOKEN_ENCRYPTION_KEY:
							process.env.TOKEN_ENCRYPTION_KEY ??
							Buffer.alloc(32, 1).toString("base64"),
						// Fixed, non-secret signing key: password sign-in counts
						// attempts under a keyed hash of the name, and refuses to
						// sign anyone in when no NEXTAUTH_SECRET is configured.
						NEXTAUTH_SECRET:
							process.env.NEXTAUTH_SECRET ?? "integration-test-nextauth-secret",
					},
				},
			},
		],
	},
});
