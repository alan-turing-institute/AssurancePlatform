import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	createStubSandbox,
	runScript,
	type StubSandbox,
} from "@/src/__tests__/utils/command-stub-kit";

/**
 * check-image.sh's argument handling, with `docker` and `curl` replaced by
 * stubs that record their calls. No image is built or started.
 */

const SCRIPT = path.join(process.cwd(), "scripts", "check-image.sh");

let sandbox: StubSandbox;

beforeEach(() => {
	sandbox = createStubSandbox({ docker: "", curl: "" });
});

afterEach(() => {
	sandbox.remove();
});

/** Docker's first step fails, so a run that gets past the arguments ends at once. */
function check(args: string[]) {
	return runScript("/bin/bash", [SCRIPT, ...args], {
		cwd: sandbox.root,
		env: sandbox.env({ STUB_FAIL_ON: "network create" }),
	});
}

function dockerCalls(): number {
	return sandbox.calls().filter((call) => call.name === "docker").length;
}

describe("check-image.sh's arguments", () => {
	it.each([
		["no arguments", []],
		["only an image", ["tea:test"]],
		["three arguments", ["tea:test", "bun", "extra"]],
	])("exits 2 without calling docker given %s", (_label, args) => {
		const run = check(args);
		expect(run.status).toBe(2);
		expect(run.stderr).toContain("usage");
		expect(dockerCalls()).toBe(0);
	});

	it.each([
		"deno",
		"Bun",
		"NODE",
		"",
		"node ",
		"bun;true",
	])("exits 2 without calling docker given the runtime %j", (runtime) => {
		const run = check(["tea:test", runtime]);
		expect(run.status).toBe(2);
		expect(run.stderr).toContain("runtime must be node or bun");
		expect(dockerCalls()).toBe(0);
	});

	it.each([
		"node",
		"bun",
	])("goes on to docker given the runtime %s", (runtime) => {
		check(["tea:test", runtime]);
		expect(dockerCalls()).toBeGreaterThan(0);
	});
});
