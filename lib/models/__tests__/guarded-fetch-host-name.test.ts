import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { HostNameResult, ResultMark } from "./guarded-fetch-child";

/**
 * The guard connects to an address it has checked, and still checks that the
 * server's certificate names the host that was asked for. Two servers hold
 * certificates from one test authority, one for `localhost` and one for
 * another name. Each request is made by a child process that trusts the
 * authority, once on Node and once on Bun. The request to the right name shows
 * the authority is trusted, so the refusal of the other is about the name.
 *
 * A missing `openssl` or `bun` skips the cases that need it, except in CI,
 * where they fail.
 */

const ROOT = path.resolve(import.meta.dirname, "../../..");
const CHILD = "lib/models/__tests__/guarded-fetch-child.ts";
const MARK: ResultMark = "TEA_HOST_NAME_RESULT ";
const WRONG_NAME = "other-model-server.invalid";
const CHILD_TIMEOUT_MS = 30_000;
const TEST_TIMEOUT_MS = 45_000;

function available(command: string, versionArgument: string): boolean {
	try {
		execFileSync(command, [versionArgument], { stdio: "ignore" });
		return true;
	} catch {
		return false;
	}
}

const inCi = Boolean(process.env.CI);
const canMakeCertificates = inCi || available("openssl", "version");

const runtimes = [
	{
		name: "Node",
		command: process.execPath,
		// tsx's command-line file would start a second process, which the time
		// limit's kill would not reach.
		args: ["--import", "tsx", CHILD],
		installed: true,
	},
	{
		name: "Bun",
		command: "bun",
		args: ["--no-env-file", CHILD],
		installed: inCi || available("bun", "--version"),
	},
];

interface CountingServer {
	handled: number;
	port: number;
	server: Server;
}

let folder: string | undefined;
let authorityPem = "";
let rightName: CountingServer;
let wrongName: CountingServer;

function openssl(cwd: string, args: string[]): void {
	execFileSync("openssl", args, { cwd, stdio: "ignore" });
}

const NEW_KEY = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1"];

async function startServer(cwd: string, name: string): Promise<CountingServer> {
	writeFileSync(path.join(cwd, `${name}.ext`), `subjectAltName=DNS:${name}\n`);
	openssl(cwd, [
		"req",
		...NEW_KEY,
		"-nodes",
		"-keyout",
		`${name}.key`,
		"-out",
		`${name}.csr`,
		"-subj",
		`/CN=${name}`,
	]);
	openssl(cwd, [
		"x509",
		"-req",
		"-in",
		`${name}.csr`,
		"-CA",
		"authority.pem",
		"-CAkey",
		"authority.key",
		"-CAcreateserial",
		"-extfile",
		`${name}.ext`,
		"-out",
		`${name}.pem`,
		"-days",
		"1",
	]);
	const counting = { handled: 0, port: 0 } as CountingServer;
	counting.server = createServer(
		{
			key: readFileSync(path.join(cwd, `${name}.key`)),
			cert: readFileSync(path.join(cwd, `${name}.pem`)),
		},
		(_req, res) => {
			counting.handled += 1;
			res.writeHead(200);
			res.end("{}");
		}
	);
	await new Promise<void>((resolve) =>
		counting.server.listen(0, "127.0.0.1", resolve)
	);
	counting.port = (counting.server.address() as AddressInfo).port;
	return counting;
}

function removeFolder(): void {
	if (folder) {
		rmSync(folder, { recursive: true, force: true });
	}
}

beforeAll(async () => {
	if (!canMakeCertificates) {
		return;
	}
	folder = mkdtempSync(path.join(tmpdir(), "tea-tls-"));
	try {
		openssl(folder, [
			"req",
			"-x509",
			...NEW_KEY,
			"-nodes",
			"-keyout",
			"authority.key",
			"-out",
			"authority.pem",
			"-subj",
			"/CN=tea-test-authority",
			"-days",
			"1",
		]);
		authorityPem = path.join(folder, "authority.pem");
		rightName = await startServer(folder, "localhost");
		wrongName = await startServer(folder, WRONG_NAME);
		// The servers hold their keys in memory and the children read only the
		// authority's certificate, so no private key stays on disk.
		for (const name of ["authority", "localhost", WRONG_NAME]) {
			rmSync(path.join(folder, `${name}.key`));
		}
	} catch (error) {
		removeFolder();
		throw error;
	}
}, 60_000);

afterAll(async () => {
	// Each child reads the authority's certificate as it starts, so the folder
	// stays until they have all finished.
	removeFolder();
	for (const counting of [rightName, wrongName]) {
		if (counting) {
			counting.server.closeAllConnections();
			await new Promise<void>((resolve) =>
				counting.server.close(() => resolve())
			);
		}
	}
});

/** Runs the child without blocking, because the servers answer from this process. */
function runChild(
	command: string,
	args: string[],
	port: number
): Promise<{ output: string; result: HostNameResult }> {
	// The framework's typing of ProcessEnv requires NODE_ENV; the child needs
	// none.
	const env = {} as NodeJS.ProcessEnv;
	for (const name of ["PATH", "HOME", "TMPDIR"]) {
		const value = process.env[name];
		if (value !== undefined) {
			env[name] = value;
		}
	}
	env.NODE_EXTRA_CA_CERTS = authorityPem;
	env.TEA_MODELS_LOCAL_ADDRESSES = [rightName, wrongName]
		.map((counting) => `https://localhost:${counting.port}`)
		.join(",");
	return new Promise((done, fail) => {
		const child = spawn(command, [...args, String(port)], { cwd: ROOT, env });
		child.stdin.end();
		let output = "";
		const collect = (chunk: unknown) => {
			output += String(chunk);
		};
		child.stdout.on("data", collect);
		child.stderr.on("data", collect);
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			fail(new Error(`the child did not finish: ${output}`));
		}, CHILD_TIMEOUT_MS);
		child.on("error", (error) => {
			clearTimeout(timer);
			fail(error);
		});
		child.on("close", () => {
			clearTimeout(timer);
			const line = output.split("\n").find((text) => text.startsWith(MARK));
			if (line) {
				done({ output, result: JSON.parse(line.slice(MARK.length)) });
			} else {
				fail(new Error(`the child printed no result: ${output}`));
			}
		});
	});
}

for (const { name, command, args, installed } of runtimes) {
	describe.skipIf(!(canMakeCertificates && installed))(
		`guardedFetch: certificate host names on ${name}`,
		() => {
			it(
				"reaches a server whose certificate names the host",
				async () => {
					rightName.handled = 0;
					const { result } = await runChild(command, args, rightName.port);
					expect(result).toEqual({ status: 200 });
					expect(rightName.handled).toBe(1);
				},
				TEST_TIMEOUT_MS
			);

			it(
				"refuses a server whose certificate names another host",
				async () => {
					wrongName.handled = 0;
					const { output, result } = await runChild(
						command,
						args,
						wrongName.port
					);
					expect(result).toEqual({
						code: "request-failed",
						connectErrorCodes: ["ERR_TLS_CERT_ALTNAME_INVALID"],
					});
					expect(wrongName.handled).toBe(0);
					expect(output).not.toContain("sk-host-name-SECRET");
				},
				TEST_TIMEOUT_MS
			);
		}
	);
}
