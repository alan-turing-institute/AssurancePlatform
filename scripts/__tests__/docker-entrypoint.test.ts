import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	createStubSandbox,
	repoScript,
	runScript,
	type StubCall,
	type StubSandbox,
	writeExecutable,
} from "@/src/__tests__/utils/command-stub-kit";

/**
 * Runs the image's start script against stub `node` and `bun` commands. The
 * script's fixed Prisma folder, /opt/prisma, is moved into a temporary folder;
 * nothing else in the script is changed. The Node image's `prisma` command is
 * a file that starts `#!/usr/bin/env node`, as the installed one does, so it
 * runs through whichever `node` is on PATH.
 */

const IMAGE_PRISMA = "/opt/prisma";

let sandbox: StubSandbox;
let script: string;
let prisma: string;

beforeEach(() => {
	sandbox = createStubSandbox({ node: "", bun: "" });
	prisma = path.join(sandbox.root, "opt", "prisma");
	const source = repoScript("scripts/docker-entrypoint.sh");
	if (!source.includes(IMAGE_PRISMA)) {
		throw new Error(`the start script no longer names ${IMAGE_PRISMA}`);
	}
	script = path.join(sandbox.root, "app", "docker-entrypoint.sh");
	writeExecutable(script, source.replaceAll(IMAGE_PRISMA, prisma));
	writeExecutable(
		path.join(prisma, "node_modules", ".bin", "prisma"),
		"#!/usr/bin/env node\n"
	);
});

afterEach(() => {
	sandbox.remove();
});

function start(env: Record<string, string>) {
	const run = runScript("/bin/sh", [script], {
		cwd: path.dirname(script),
		env: sandbox.env(env),
	});
	return { run, calls: sandbox.calls() };
}

function named(calls: StubCall[], name: string): StubCall[] {
	return calls.filter((call) => call.name === name);
}

function serverStarts(calls: StubCall[]): StubCall[] {
	return calls.filter((call) => call.args.includes("server.js"));
}

describe("the image's start script on Node", () => {
	it.each([
		["unset", {}],
		["node", { TEA_SERVER_RUNTIME: "node" }],
		["an empty string", { TEA_SERVER_RUNTIME: "" }],
	])("migrates with the Prisma command and execs node server.js when the runtime is %s", (_label, env) => {
		const { run, calls } = start(env);
		expect(run.status).toBe(0);
		expect(calls).toHaveLength(2);
		expect(calls[0]).toMatchObject({
			name: "node",
			nodePath: path.join(prisma, "node_modules"),
			args: [
				path.join(prisma, "node_modules", ".bin", "prisma"),
				"migrate",
				"deploy",
			],
		});
		expect(calls[1]).toMatchObject({
			name: "node",
			args: ["server.js"],
			pid: run.pid,
		});
		expect(named(calls, "bun")).toHaveLength(0);
	});

	it("does not start the server when the migration fails", () => {
		const { run, calls } = start({ STUB_FAIL_ON: "migrate" });
		expect(run.status).not.toBe(0);
		expect(calls).toHaveLength(1);
		expect(serverStarts(calls)).toHaveLength(0);
	});
});

describe("the image's start script on Bun", () => {
	it("migrates and execs the server with bun and never calls node", () => {
		const { run, calls } = start({ TEA_SERVER_RUNTIME: "bun" });
		expect(run.status).toBe(0);
		expect(named(calls, "node")).toHaveLength(0);
		expect(calls).toHaveLength(2);
		expect(calls[0]).toMatchObject({
			name: "bun",
			nodePath: path.join(prisma, "node_modules"),
			args: [
				path.join(prisma, "node_modules", "prisma", "build", "index.js"),
				"migrate",
				"deploy",
			],
		});
		expect(calls[1]).toMatchObject({
			name: "bun",
			args: ["server.js"],
			pid: run.pid,
		});
	});

	it("does not start the server when the migration fails", () => {
		const { run, calls } = start({
			TEA_SERVER_RUNTIME: "bun",
			STUB_FAIL_ON: "migrate",
		});
		expect(run.status).not.toBe(0);
		expect(named(calls, "node")).toHaveLength(0);
		expect(named(calls, "bun")).toHaveLength(1);
		expect(serverStarts(calls)).toHaveLength(0);
	});
});
