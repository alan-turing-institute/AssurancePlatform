import { existsSync, readFileSync } from "node:fs";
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
 * It stays running, and the `ss` stub reports it as listening on the port.
 */

const PORT = "45678";
const THROWAWAY_DB = /^serve_45678_\d+$/;
const DEFAULT_CONTAINER = "tea_postgres_test";

const OTHER_CONTAINER = "tea_postgres_test_b";

/**
 * `node` and `bun`: the server stays up, the migration prints the database it
 * was given, and every other call returns at once.
 */
const RUNTIME_STUB = [
	'case "$*" in',
	'*server.js*) echo "server stub starting"; exec /bin/sleep 30 ;;',
	'*"migrate deploy"*) echo "$DATABASE_URL" ;;',
	"esac",
].join("\n");
const DOCKER_STUB = '[ "$1" = port ] && printf "%s" "$STUB_DB_PORTS"';

/** `docker port` prints a line for IPv4 and one for IPv6. */
const DB_PORTS = "0.0.0.0:5440\n[::]:5440";

/** An `ss -ltnp` line for the port, held by the process number given. */
function listener(pid: string): string {
	return `printf 'LISTEN 0 511 127.0.0.1:${PORT} 0.0.0.0:* users:(("server",pid=%s,fd=3))\\n' "${pid}"`;
}

/** The server's process number, from the state file the script wrote. */
const SERVER_PID = `$(sed -n 's/^PID=//p' "$HOME/checkout/.tmp/serve-production-build/${PORT}.state")`;

function ssStub(...pids: string[]): string {
	return `if [ "$1" = -ltnp ]; then ${pids.map(listener).join("; ")}; fi`;
}

let sandbox: StubSandbox;
let checkout: string;
let script: string;

function stub(name: string, body: string) {
	writeExecutable(path.join(sandbox.bin, name), `#!/bin/sh\n${body}\n`);
}

beforeEach(() => {
	sandbox = createStubSandbox({
		node: RUNTIME_STUB,
		bun: RUNTIME_STUB,
		docker: DOCKER_STUB,
		ss: ssStub(SERVER_PID),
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
	stopServer();
	sandbox.remove();
});

function stopServer() {
	if (!existsSync(stateFile())) {
		return;
	}
	const pid = Number(stateValue("PID"));
	if (pid > 0) {
		try {
			process.kill(pid);
		} catch {
			// already stopped
		}
	}
}

function up(env: Record<string, string>) {
	return runScript("/bin/bash", [script, "up", PORT], {
		cwd: checkout,
		env: sandbox.env({
			SEED_USER_PASSWORD: "Throwaway1!", // pragma: allowlist secret
			STUB_DB_PORTS: DB_PORTS,
			...env,
		}),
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

function down(env: Record<string, string> = {}) {
	return runScript("/bin/bash", [script, "down", PORT], {
		cwd: checkout,
		env: sandbox.env(env),
	});
}

function stateFile(): string {
	return path.join(checkout, ".tmp", "serve-production-build", `${PORT}.state`);
}

function stateValue(key: string): string | undefined {
	return readFileSync(stateFile(), "utf8")
		.split("\n")
		.find((line) => line.startsWith(`${key}=`))
		?.slice(key.length + 1);
}

/** The container each `docker` call named: the first argument after the verb. */
function containersUsed(): string[] {
	const named = sandbox
		.calls()
		.filter((call) => call.name === "docker")
		.map((call) => call.args[1] ?? "");
	return [...new Set(named)];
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

describe("serve-production-build.sh's READY line", () => {
	it("is not printed when the server exits, and the server log is shown", () => {
		stub(
			"node",
			'case "$*" in *server.js*) echo "listen EADDRINUSE"; exit 1 ;; esac'
		);
		stub("ss", "");

		const run = up({});
		expect(run.status).toBe(1);
		expect(run.stdout).not.toContain("READY");
		expect(run.stderr).toContain("listen EADDRINUSE");
	});

	it.each([
		["only another process", ["1"]],
		["another process beside the server", [SERVER_PID, "1"]],
	])("is not printed when %s listens on the port", (_label, pids) => {
		stub("ss", ssStub(...pids));
		stub("sleep", "exit 0");

		const run = up({});
		expect(run.status).toBe(1);
		expect(run.stdout).not.toContain("READY");
		expect(run.stderr).toContain("server stub starting");
	});

	it("is not printed, and the reason is given, when nothing answers for a static file", () => {
		stub(
			"curl",
			'case "$*" in *_next*) printf 000; exit 7 ;; esac\nprintf 200'
		);

		const run = up({});
		expect(run.status).toBe(1);
		expect(run.stdout).not.toContain("READY");
		expect(run.stderr).toContain("nothing answered");
	});
});

describe("serve-production-build.sh's database container", () => {
	it("is the one named, on the port it reports, for up and for down", () => {
		const run = up({ TEA_TEST_DB_CONTAINER: OTHER_CONTAINER });
		expect(run.status).toBe(0);
		expect(stateValue("CONTAINER")).toBe(OTHER_CONTAINER);
		const migrateLog = stateFile().replace(".state", ".migrate.log");
		expect(readFileSync(migrateLog, "utf8")).toContain("@localhost:5440/");

		stopServer();
		expect(down().status).toBe(0);
		expect(sql("DROP DATABASE")).toHaveLength(1);
		expect(containersUsed()).toEqual([OTHER_CONTAINER]);
	});

	it("is the default for a state file that names none", () => {
		writeExecutable(stateFile(), `DB=serve_${PORT}_1\nPORT=${PORT}\n`);

		const run = down({ TEA_TEST_DB_CONTAINER: OTHER_CONTAINER });
		expect(run.status).toBe(0);
		expect(containersUsed()).toEqual([DEFAULT_CONTAINER]);
	});

	it.each([
		"tea postgres",
		"tea;true",
		"--privileged",
	])("is refused before anything runs when named %j", (name) => {
		const run = up({ TEA_TEST_DB_CONTAINER: name });
		expect(run.status).toBe(2);
		expect(run.stderr).toContain("TEA_TEST_DB_CONTAINER");
		expect(sandbox.calls()).toEqual([]);
		expect(existsSync(path.join(checkout, ".tmp"))).toBe(false);
	});

	it("is refused by down when the state file holds an invalid name", () => {
		writeExecutable(stateFile(), `DB=serve_${PORT}_1\nCONTAINER=a;b\n`);

		expect(down().status).toBe(1);
		expect(sandbox.calls()).toEqual([]);
	});

	it("is refused with a message when it reports no port", () => {
		const run = up({ STUB_DB_PORTS: "" });
		expect(run.status).toBe(2);
		expect(run.stderr).toContain("no port");
		expect(sql("CREATE DATABASE")).toEqual([]);
		expect(sandbox.calls().filter((call) => call.name === "bun")).toEqual([]);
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
