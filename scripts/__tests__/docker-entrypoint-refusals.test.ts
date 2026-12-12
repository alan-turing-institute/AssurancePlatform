import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	createStubSandbox,
	repoScript,
	runScript,
	type StubSandbox,
	writeExecutable,
} from "@/src/__tests__/utils/command-stub-kit";

/**
 * The image's start script refuses a runtime setting it does not accept, and a
 * runtime the image does not hold, before it runs any command.
 */

let sandbox: StubSandbox;
let script: string;

function setUp(stubs: Record<string, string>) {
	sandbox = createStubSandbox(stubs);
	script = path.join(sandbox.root, "app", "docker-entrypoint.sh");
	writeExecutable(script, repoScript("scripts/docker-entrypoint.sh"));
}

afterEach(() => {
	sandbox.remove();
});

function start(env: Record<string, string>) {
	// PATH holds only the stubs, so a real node or bun on the host cannot answer.
	return runScript("/bin/sh", [script], {
		cwd: path.dirname(script),
		env: sandbox.env({ PATH: sandbox.bin, ...env }),
	});
}

describe("the image's start script refuses an unusable runtime", () => {
	beforeEach(() => {
		setUp({ node: "", bun: "" });
	});

	it.each([
		"deno",
		"Bun",
		"NODE",
		"node ",
		"bun;true",
	])("exits non-zero with one message and runs nothing given %j", (value) => {
		const run = start({ TEA_SERVER_RUNTIME: value });
		expect(run.status).not.toBe(0);
		expect(run.stderr.trim().split("\n")).toHaveLength(1);
		expect(run.stderr).toContain("TEA_SERVER_RUNTIME must be node or bun");
		expect(run.stdout).not.toContain("Running database migrations");
		expect(sandbox.calls()).toHaveLength(0);
	});
});

describe("the image's start script refuses a runtime the image lacks", () => {
	it("says so when the setting is bun and there is only node", () => {
		setUp({ node: "" });
		const run = start({ TEA_SERVER_RUNTIME: "bun" });
		expect(run.status).not.toBe(0);
		expect(run.stderr.trim().split("\n")).toHaveLength(1);
		expect(run.stderr).toContain("this image has no bun");
		expect(run.stdout).not.toContain("Running database migrations");
		expect(sandbox.calls()).toHaveLength(0);
	});

	it("says so when the setting is unset and there is only bun", () => {
		setUp({ bun: "" });
		const run = start({});
		expect(run.status).not.toBe(0);
		expect(run.stderr.trim().split("\n")).toHaveLength(1);
		expect(run.stderr).toContain("this image has no node");
		expect(sandbox.calls()).toHaveLength(0);
	});
});
