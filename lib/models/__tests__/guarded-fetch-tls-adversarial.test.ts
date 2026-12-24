import { execFileSync } from "node:child_process";
import diagnosticsChannel from "node:diagnostics_channel";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GuardedFetchError, guardedFetch } from "@/lib/models/guarded-fetch";
import { lookupReturning } from "@/src/__tests__/utils/model-adversarial-kit";

/**
 * The guard connects to an address it has checked, but still checks the
 * server's certificate. A server with a self-signed certificate is refused.
 * The certificate is made for this run and thrown away with the temp folder.
 *
 * The test proves three things. The client refused the certificate: undici's
 * `undici:client:connectError` channel, filtered to this server, records
 * exactly `DEPTH_ZERO_SELF_SIGNED_CERT`. The server was reached: it saw at
 * least one TCP connection. Nothing was served: no request was handled. The
 * server's own TLS error events are not used, because some runtimes never emit
 * them and, where they are emitted, a reset does not name the certificate as
 * the reason.
 */

function opensslAvailable(): boolean {
	try {
		execFileSync("openssl", ["version"], { stdio: "ignore" });
		return true;
	} catch {
		return false;
	}
}

const available = opensslAvailable();

let server: Server | undefined;
let port = 0;
let handled = 0;
let connections = 0;

beforeAll(async () => {
	if (!available) {
		return;
	}
	const folder = mkdtempSync(path.join(tmpdir(), "tea-tls-"));
	let credentials: { key: Buffer; cert: Buffer };
	try {
		const privatePem = path.join(folder, "server-private.pem");
		const certPem = path.join(folder, "server-cert.pem");
		execFileSync(
			"openssl",
			[
				"req",
				"-x509",
				"-newkey",
				"rsa:2048",
				"-nodes",
				"-keyout",
				privatePem,
				"-out",
				certPem,
				"-subj",
				"/CN=localhost",
				"-days",
				"1",
			],
			{ stdio: "ignore" }
		);
		credentials = {
			key: readFileSync(privatePem),
			cert: readFileSync(certPem),
		};
	} finally {
		rmSync(folder, { recursive: true, force: true });
	}
	server = createServer(credentials, (_req, res) => {
		handled += 1;
		res.writeHead(200);
		res.end("secret answer");
	});
	server.on("connection", () => {
		connections += 1;
	});
	await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
	port = (server.address() as AddressInfo).port;
});

// Resolves true once the server has seen a connection, or false if none
// arrives within the bound. The client's refusal can reach the caller before
// the server emits its own event, so the record is awaited, not assumed.
function connectionRecorded(boundMs: number): Promise<boolean> {
	if (connections > 0) {
		return Promise.resolve(true);
	}
	return new Promise<boolean>((resolve) => {
		const onRecorded = () => {
			clearTimeout(timer);
			resolve(true);
		};
		const timer = setTimeout(() => {
			server?.off("connection", onRecorded);
			resolve(false);
		}, boundMs);
		server?.once("connection", onRecorded);
	});
}

afterAll(async () => {
	server?.closeAllConnections();
	await new Promise<void>((resolve) => {
		if (server) {
			server.close(() => resolve());
		} else {
			resolve();
		}
	});
});

describe.skipIf(!available)("guardedFetch: certificates", () => {
	it("refuses a server whose certificate is not trusted, even at an address on the operator's list", async () => {
		// Only records made during this attempt count, so a retry cannot pass on
		// an earlier attempt's record.
		connections = 0;
		handled = 0;
		vi.stubEnv("TEA_MODELS_LOCAL_ADDRESSES", `https://localhost:${port}`);
		// Connection failures undici reports for this test's server only; the
		// guard's start-up self-check publishes its own entry on the same channel.
		const connectErrorCodes: string[] = [];
		const onConnectError = (message: unknown) => {
			const { error, connectParams } = message as {
				error?: NodeJS.ErrnoException;
				connectParams?: { host?: string };
			};
			if (connectParams?.host === `localhost:${port}`) {
				connectErrorCodes.push(String(error?.code));
			}
		};
		diagnosticsChannel.subscribe("undici:client:connectError", onConnectError);
		try {
			const outcome = await guardedFetch(
				`https://localhost:${port}/v1/models`,
				{ headers: { authorization: "Bearer sk-tls-SECRET" } },
				{ lookup: lookupReturning("127.0.0.1"), timeoutMs: 3000 }
			).then(
				() => null,
				(error: unknown) => error
			);
			expect(outcome).toBeInstanceOf(GuardedFetchError);
			expect((outcome as GuardedFetchError).code).toBe("request-failed");
			expect(String(outcome)).not.toContain("sk-tls-SECRET");
			expect(String(outcome)).not.toContain(String(port));
			// The client refused the certificate itself, and the server was reached
			// but served nothing.
			expect(connectErrorCodes).toEqual(["DEPTH_ZERO_SELF_SIGNED_CERT"]);
			const reached = await connectionRecorded(1500);
			expect(reached, "the server never saw a connection").toBe(true);
			expect(connections).toBeGreaterThan(0);
			expect(handled).toBe(0);
		} finally {
			diagnosticsChannel.unsubscribe(
				"undici:client:connectError",
				onConnectError
			);
			vi.unstubAllEnvs();
		}
	});
});
