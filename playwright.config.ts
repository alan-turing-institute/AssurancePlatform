import { defineConfig, devices } from "@playwright/test";

// Defaults to the standard local dev server; set E2E_BASE_URL to point the
// suite at a different server (a throwaway build, a staging box) instead.
// An empty string counts as unset, so `E2E_BASE_URL=` behaves the same as
// leaving it unset rather than producing an empty base URL.
const externalBaseURL = process.env.E2E_BASE_URL || undefined;
const baseURL = externalBaseURL ?? "http://localhost:3000";

// With CI set, the suite starts the standalone production server itself.
// TEA_SERVER_RUNTIME picks the runtime that runs it: "node" (the default) or
// "bun". The tests themselves always run on Node.
const serverRuntime = process.env.TEA_SERVER_RUNTIME || "node";
if (serverRuntime !== "node" && serverRuntime !== "bun") {
	throw new Error(
		`TEA_SERVER_RUNTIME must be "node" or "bun", not "${serverRuntime}"`
	);
}

// The one origin a server started by this suite may reach over plain http on
// this machine (TEA_MODELS_LOCAL_ADDRESSES); e2e/model-address-guard.spec.ts
// listens on this port. It is set only when the suite starts the server itself
// (CI set, no E2E_BASE_URL), because outside CI Playwright may reuse a dev
// server that was never given the setting. Workers inherit the variable set
// here. Against an external server, set E2E_LISTED_MODEL_PORT to the port of
// the origin that server was started with, or leave it unset to skip that one
// test.
if (!externalBaseURL && process.env.CI) {
	process.env.E2E_LISTED_MODEL_PORT ||= "47811";
}

export default defineConfig({
	globalSetup: "./e2e/global-setup.ts",
	testDir: "./e2e",
	timeout: 30_000,
	expect: {
		timeout: 5000,
	},
	fullyParallel: true,
	forbidOnly: !!process.env.CI,
	retries: process.env.CI ? 2 : 0,
	workers: process.env.CI ? 2 : undefined,
	// The "github" reporter only annotates the PR — it never writes a
	// playwright-report/ folder, so CI's "Upload Playwright report" step had
	// nothing to upload, pass or fail (0 artifacts on a failed run, 2026-07-17).
	// Keep github annotations and also emit the html report CI uploads.
	reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "html",
	use: {
		baseURL,
		trace: "on-first-retry",
		screenshot: "only-on-failure",
	},
	projects: [
		{
			name: "setup",
			testMatch: /auth\.setup\.ts/,
			// The server belongs to this project, not the top level, so that it
			// starts after global setup and a refused database reset ends the run
			// without it. "chromium" depends on this project; with --no-deps it
			// runs without a server being started.
			//
			// Omitted entirely when E2E_BASE_URL points at an already-running
			// server: Playwright only manages a server it started itself under
			// this key, and reuseExistingServer would still race an external
			// server's readiness against this project's own "bun run
			// dev"/standalone-server command.
			...(externalBaseURL
				? {}
				: {
						webServer: {
							command: process.env.CI
								? `${serverRuntime} .next/standalone/server.js`
								: "bun run dev",
							url: baseURL,
							...(process.env.E2E_LISTED_MODEL_PORT
								? {
										env: {
											TEA_MODELS_LOCAL_ADDRESSES: `http://localhost:${process.env.E2E_LISTED_MODEL_PORT}`,
										},
									}
								: {}),
							reuseExistingServer: !process.env.CI,
							timeout: 120_000,
						},
					}),
		},
		{
			name: "chromium",
			use: {
				...devices["Desktop Chrome"],
				storageState: "e2e/.auth/chris.json",
			},
			dependencies: ["setup"],
		},
	],
});
