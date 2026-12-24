import { existsSync } from "node:fs";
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
 * Runs a copy of serve-production-build.sh in a temporary checkout, with every
 * command that would build, reach Docker or the network replaced by a stub, so
 * `up` runs to the end without touching anything real. The server it starts
 * is a stub too, so the test sees which runtime was asked to run server.js.
 */

const PORT = "45678";
const THROWAWAY_DB = /^serve_45678_\d+$/;

let sandbox: StubSandbox;
let checkout: string;
let script: string;

beforeEach(() => {
	sandbox = createStubSandbox({
		node: "",
		bun: "",
		docker: "",
		ss: "",
		git: "",
		openssl: "printf 0123",
		curl: "printf 200",
	});
	checkout = path.join(sandbox.root, "checkout");
	script = path.join(checkout, "scripts", "serve-production-build.sh");
	writeExecutable(script, repoScript("scripts/serve-production-build.sh"));
	writeExecutable(
		path.join(checkout, ".next", "static", "chunks", "main.js"),
		""
	);
	writeExecutable(path.join(checkout, "public", "favicon.ico"), "");
});

afterEach(() => {
	sandbox.remove();
});

function up(env: Record<string, string>) {
	return runScript("/bin/bash", [script, "up", PORT], {
		cwd: checkout,
		env: sandbox.env({ SEED_USER_PASSWORD: "Throwaway1!", ...env }),
	});
}

function serverStart(calls: StubCall[]): StubCall | undefined {
	return calls.find((call) =>
		call.args.some((arg) => arg.endsWith("standalone/server.js"))
	);
}

/** Waits for the server stub, which the script starts in the background. */
async function waitForServerStart(): Promise<StubCall | undefined> {
	const end = Date.now() + 5000;
	let found = serverStart(sandbox.calls());
	while (!found && Date.now() < end) {
		await new Promise((resolve) => setTimeout(resolve, 20));
		found = serverStart(sandbox.calls());
	}
	return found;
}

function down() {
	return runScript("/bin/bash", [script, "down", PORT], {
		cwd: checkout,
		env: sandbox.env(),
	});
}

function stateFile(): string {
	return path.join(checkout, ".tmp", "serve-production-build", `${PORT}.state`);
}

/** The SQL of every `docker exec ... psql -c` call that starts with `verb`. */
function sql(verb: string): string[] {
	return sandbox
		.calls()
		.filter((call) => call.name === "docker")
		.map((call) => call.args.at(-1) ?? "")
		.filter((statement) => statement.startsWith(verb));
}

describe("serve-production-build.sh down, when the server never started", () => {
	it("drops the database and removes the state file", () => {
		expect(up({ STUB_FAIL_ON: "migrate deploy" }).status).toBe(1);
		const [created] = sql("CREATE DATABASE");
		const name = created?.split(" ").at(-1);
		expect(name).toMatch(THROWAWAY_DB);

		const run = down();
		expect(run.status).toBe(0);
		expect(sql("DROP DATABASE")).toEqual([`DROP DATABASE IF EXISTS ${name}`]);
		expect(existsSync(stateFile())).toBe(false);
	});
});

describe("serve-production-build.sh's server runtime", () => {
	it.each([
		"deno",
		"Bun",
		"NODE",
		" node",
		"bun ",
		"bun;true",
		"bun --smol",
		"node\nbun",
	])("refuses %j before doing anything", (value) => {
		const run = up({ TEA_SERVER_RUNTIME: value });
		expect(run.status).toBe(2);
		expect(run.stderr).toContain("TEA_SERVER_RUNTIME");
		expect(sandbox.calls()).toEqual([]);
		expect(existsSync(path.join(checkout, ".tmp"))).toBe(false);
	});

	it.each([
		["unset", {}],
		["node", { TEA_SERVER_RUNTIME: "node" }],
		["an empty string", { TEA_SERVER_RUNTIME: "" }],
	])("starts the server with node when the runtime is %s", async (_label, env) => {
		const run = up(env);
		expect(run.status).toBe(0);
		const started = await waitForServerStart();
		expect(started?.name).toBe("node");
	});

	it("starts the server with bun, and never calls node, when the runtime is bun", async () => {
		const run = up({ TEA_SERVER_RUNTIME: "bun" });
		expect(run.status).toBe(0);
		const started = await waitForServerStart();
		expect(started?.name).toBe("bun");
		expect(sandbox.calls().filter((call) => call.name === "node")).toEqual([]);
	});
});
