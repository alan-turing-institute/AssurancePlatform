import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The browser-test configuration's choice of runtime for the standalone
 * server it starts in CI, read from TEA_SERVER_RUNTIME when the file loads.
 */

interface LoadedConfig {
	projects?: { name?: string; webServer?: { command?: string } }[];
	webServer?: unknown;
}

/**
 * A project's server starts after global setup; a top-level one starts before
 * it, so a refused database reset would wait for the site first.
 */
function setupServer(config: LoadedConfig) {
	return config.projects?.find((project) => project.name === "setup")
		?.webServer;
}

async function loadConfig(runtime?: string): Promise<LoadedConfig> {
	if (runtime !== undefined) {
		vi.stubEnv("TEA_SERVER_RUNTIME", runtime);
	}
	vi.resetModules();
	const loaded = await import("../../playwright.config");
	return loaded.default as LoadedConfig;
}

beforeEach(() => {
	vi.stubEnv("CI", "true");
	vi.stubEnv("E2E_BASE_URL", "");
	vi.stubEnv("E2E_LISTED_MODEL_PORT", "");
	vi.stubEnv("TEA_SERVER_RUNTIME", undefined);
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.resetModules();
});

describe("the browser tests' server runtime", () => {
	it.each([
		["unset", undefined, "node"],
		["an empty string", "", "node"],
		["node", "node", "node"],
		["bun", "bun", "bun"],
	])("starts the standalone server with %s as %s", async (_label, runtime, expected) => {
		const config = await loadConfig(runtime);
		expect(setupServer(config)?.command).toBe(
			`${expected} .next/standalone/server.js`
		);
	});

	it("declares no top-level server", async () => {
		const config = await loadConfig();
		expect(config.webServer).toBeUndefined();
	});

	it.each([
		"deno",
		"Bun",
		"NODE",
		" node",
		"bun ",
		"bun;true",
		"bun --smol",
		"node && bun",
	])("refuses %j", async (runtime) => {
		await expect(loadConfig(runtime)).rejects.toThrow("TEA_SERVER_RUNTIME");
	});
});
