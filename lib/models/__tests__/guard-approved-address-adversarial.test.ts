import { createServer, type Server } from "node:http";
import type { AddressInfo, LookupFunction } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGuardedAgent } from "@/lib/models/guarded-agent";
import { guardedFetch } from "@/lib/models/guarded-fetch";
import { fetch as undiciFetch } from "@/lib/models/real-undici";
import { lookupReturning } from "@/src/__tests__/utils/model-adversarial-kit";

/**
 * Two servers on one port, on two loopback addresses: the one the guard's
 * lookup approves (127.0.0.2) and the one the system resolver gives for
 * `localhost` (127.0.0.1). A connection must go to the address the guard's
 * lookup approved, through the installed undici the server uses.
 */

const APPROVED = "127.0.0.2";
const OTHER = "127.0.0.1";

interface Listener {
	close(): Promise<void>;
	connections: number;
	hits: number;
	port: number;
}

async function listen(host: string, port: number): Promise<Listener> {
	const server: Server = createServer((_request, response) => {
		listener.hits += 1;
		response.writeHead(200, { "content-type": "application/json" });
		response.end(JSON.stringify({ models: [] }));
	});
	const listener: Listener = {
		connections: 0,
		hits: 0,
		port,
		close: () => {
			server.closeAllConnections();
			return new Promise<void>((resolve) => server.close(() => resolve()));
		},
	};
	server.on("connection", () => {
		listener.connections += 1;
	});
	await new Promise<void>((resolve) => server.listen(port, host, resolve));
	listener.port = (server.address() as AddressInfo).port;
	return listener;
}

/** Answers a lookup for every address with the approved one, and a single-address lookup with the other. */
const splitAnswer = ((
	_hostname: string,
	options: { all?: boolean },
	callback: (...args: unknown[]) => void
) => {
	if (options.all) {
		callback(null, [{ address: APPROVED, family: 4 }]);
	} else {
		callback(null, OTHER, 4);
	}
}) as unknown as LookupFunction;

const onlyApproved = (address: string) => address !== APPROVED;

/** True when a server can listen on `host` on this machine. */
async function canListenOn(host: string): Promise<boolean> {
	const probe = createServer();
	try {
		await new Promise<void>((resolve, reject) => {
			probe.once("error", reject);
			probe.listen(0, host, resolve);
		});
		await new Promise<void>((resolve) => probe.close(() => resolve()));
		return true;
	} catch {
		return false;
	}
}

// Only Linux routes all of 127.0.0.0/8 to loopback by default; elsewhere (macOS,
// for one) 127.0.0.2 cannot be bound without configuring an alias, so these
// tests are skipped where the bind fails. CI runs on Linux, where they run.
const cannotBindApproved = !(await canListenOn(APPROVED));

let other: Listener;
let approved: Listener;

beforeEach(async () => {
	other = await listen(OTHER, 0);
	approved = await listen(APPROVED, other.port);
});

afterEach(async () => {
	vi.unstubAllEnvs();
	await approved.close();
	await other.close();
});

async function fetchThroughAgent(lookup: LookupFunction): Promise<number> {
	const agent = createGuardedAgent(lookup, onlyApproved);
	try {
		const response = await undiciFetch(`http://localhost:${other.port}/`, {
			dispatcher: agent,
		});
		await response.arrayBuffer();
		return response.status;
	} finally {
		await agent.destroy();
	}
}

describe.skipIf(cannotBindApproved)(
	"the connection goes to the address the guard approved",
	() => {
		it("connects to the approved address, not the one the system resolver gives", async () => {
			expect(await fetchThroughAgent(lookupReturning(APPROVED))).toBe(200);
			expect(approved.hits).toBe(1);
			expect(other.connections).toBe(0);
		});

		it("connects to the address of the checked answer when a second kind of lookup would answer differently", async () => {
			expect(await fetchThroughAgent(splitAnswer)).toBe(200);
			expect(approved.hits).toBe(1);
			expect(other.connections).toBe(0);
		});

		it("reaches a listed origin through the approved address in guardedFetch", async () => {
			vi.stubEnv(
				"TEA_MODELS_LOCAL_ADDRESSES",
				`http://localhost:${other.port}`
			);
			const response = await guardedFetch(
				`http://localhost:${other.port}/api/tags`,
				undefined,
				{ lookup: lookupReturning(APPROVED), timeoutMs: 5000 }
			);
			await response.arrayBuffer();
			expect(response.status).toBe(200);
			expect(approved.hits).toBe(1);
			expect(other.connections).toBe(0);
		});
	}
);

describe.skipIf(cannotBindApproved)(
	"a listed origin does not open the guard for any other origin",
	() => {
		it.each([
			["another name", (port: number) => `https://model.example:${port}/`],
			[
				"the listed name over https",
				(port: number) => `https://localhost:${port}/`,
			],
			[
				"the listed name on another port",
				(port: number) => `https://localhost:${port + 1}/`,
			],
		])("refuses %s whose lookup gives a private address", async (_label, url) => {
			vi.stubEnv(
				"TEA_MODELS_LOCAL_ADDRESSES",
				`http://localhost:${other.port}`
			);
			const outcome = await guardedFetch(url(other.port), undefined, {
				lookup: lookupReturning(APPROVED),
				timeoutMs: 5000,
			}).then(
				() => "let through",
				(error: { code?: string }) => error.code
			);
			expect(outcome).toBe("blocked-address");
			expect(approved.connections + other.connections).toBe(0);
		});
	}
);
