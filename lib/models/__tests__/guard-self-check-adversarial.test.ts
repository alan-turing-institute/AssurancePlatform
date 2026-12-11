import { generateText } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { register } from "@/instrumentation";
import { chatModelFor } from "@/lib/models/adapters";
import { rankCandidates } from "@/lib/models/clef";
import { testConnection } from "@/lib/models/connection-test";
import type { ModelConnectionAccess } from "@/lib/models/connection-types";
import { resetGuardState } from "@/lib/models/guard-state";
import {
	GuardedFetchError,
	guardedFetch,
	NOT_REACHABLE_MESSAGE,
} from "@/lib/models/guarded-fetch";
import {
	type CountingServer,
	captureLogs,
	countingLookup,
	gate,
	json,
	type LogCapture,
	lookupReturning,
	sleep,
	startServer,
} from "@/src/__tests__/utils/model-adversarial-kit";

/**
 * Adversarial tests of the address guard's self-check: what it counts as a
 * pass, what every caller sees when it fails, and how requests that arrive
 * before its verdict are held. The first call to the installed undici's fetch
 * in a process is the check's own test connection, since no request may reach
 * the network before the verdict; `network.probe` decides what that call does.
 */

type Probe = (
	real: () => Promise<unknown>,
	signal: AbortSignal | undefined
) => Promise<unknown>;

const network = vi.hoisted(() => ({
	/** Calls to the installed undici's fetch since the test began. */
	calls: 0,
	probe: undefined as Probe | undefined,
	/** The agent drops the guard's resolver, as a substituted undici does. */
	agentIgnoresLookup: false,
	/** The address test lets every address through. */
	allowEveryAddress: false,
}));

vi.mock("@/lib/models/real-undici", async (importOriginal) => {
	const real =
		await importOriginal<typeof import("@/lib/models/real-undici")>();
	class SubstitutableAgent extends real.Agent {
		constructor(options?: ConstructorParameters<typeof real.Agent>[0]) {
			super(network.agentIgnoresLookup ? {} : options);
		}
	}
	const realFetch = real.fetch as (...args: unknown[]) => Promise<unknown>;
	const fetch = (input: unknown, init?: { signal?: AbortSignal }) => {
		network.calls += 1;
		const callReal = () => realFetch(input, init);
		if (network.calls === 1 && network.probe) {
			return network.probe(callReal, init?.signal);
		}
		return callReal();
	};
	return { ...real, Agent: SubstitutableAgent, fetch };
});

/**
 * Some tests load fresh copies of the modules. They all get the first copy of
 * the logger, so the log capture sees what every copy logs.
 */
const firstLogger = vi.hoisted(() => ({
	module: undefined as typeof import("@/lib/logger") | undefined,
}));

vi.mock("@/lib/logger", async (importOriginal) => {
	firstLogger.module ??= await importOriginal<typeof import("@/lib/logger")>();
	return firstLogger.module;
});

vi.mock("@/lib/models/address-checks", async (importOriginal) => {
	const real =
		await importOriginal<typeof import("@/lib/models/address-checks")>();
	return {
		...real,
		isBlockedAddress: (address: string) =>
			!network.allowEveryAddress && real.isBlockedAddress(address),
	};
});

const KEY = "sk-guard-check-SECRET-3301";

let logs: LogCapture;
const servers: CountingServer[] = [];

beforeEach(() => {
	resetGuardState();
	network.calls = 0;
	network.probe = undefined;
	network.agentIgnoresLookup = false;
	network.allowEveryAddress = false;
	vi.unstubAllEnvs();
	vi.stubEnv("TEA_MODELS_LOCAL_ADDRESSES", "");
	logs = captureLogs((name, value) => vi.stubEnv(name, value));
});

afterEach(async () => {
	logs.stop();
	vi.unstubAllEnvs();
	resetGuardState();
	await Promise.all(servers.splice(0).map((started) => started.close()));
});

/** A local model server whose origin is on the operator's list. */
async function listedServer(): Promise<CountingServer> {
	const started = await startServer((_hit, response) =>
		json(response, { ok: true })
	);
	servers.push(started);
	vi.stubEnv("TEA_MODELS_LOCAL_ADDRESSES", started.origin);
	return started;
}

/** The guard's code for a refusal, read by name so it works across module instances. */
async function outcomeOf(promise: Promise<unknown>): Promise<string> {
	try {
		await promise;
		return "let through";
	} catch (error) {
		const named = error as { name?: string; code?: string };
		return named.name === "GuardedFetchError"
			? String(named.code)
			: `other error: ${String(error)}`;
	}
}

/** The outcome, or "still waiting" when the promise has not settled within `ms`. */
function outcomeWithin(promise: Promise<unknown>, ms: number) {
	return Promise.race([
		outcomeOf(promise),
		sleep(ms).then(() => "still waiting"),
	]);
}

function logged(level: string): number {
	return logs.entries.filter((entry) => entry.level === level).length;
}

const answerTheProbe: Probe = () => Promise.resolve(new Response("reached"));
const failWithError =
	(error: Error): Probe =>
	() =>
		Promise.reject(error);
const holdUntil =
	(opened: Promise<void>): Probe =>
	async (real) => {
		await opened;
		return real();
	};

describe("the self-check counts only the guard's own refusal as a pass", () => {
	it("passes with the real guard: listed origins are answered and loopback names refused", async () => {
		const target = await listedServer();
		const response = await guardedFetch(`${target.origin}/api/tags`);
		expect(await response.json()).toEqual({ ok: true });
		expect(
			await outcomeOf(
				guardedFetch("https://model.example/", undefined, {
					lookup: lookupReturning("127.0.0.1"),
					timeoutMs: 2000,
				})
			)
		).toBe("blocked-address");
		await guardedFetch(`${target.origin}/again`);
		expect(logged("error")).toBe(0);
		expect(logged("info")).toBe(1);
	});

	it("passes when the refusal arrives wrapped, as undici reports it", async () => {
		network.probe = failWithError(
			new TypeError("fetch failed", {
				cause: new GuardedFetchError("blocked-address"),
			})
		);
		const target = await listedServer();
		expect(await outcomeOf(guardedFetch(`${target.origin}/`))).toBe(
			"let through"
		);
	});

	it.each<[string, () => void]>([
		[
			"the address test lets loopback through",
			() => {
				network.allowEveryAddress = true;
			},
		],
		[
			"the agent ignores the guard's resolver",
			() => {
				network.agentIgnoresLookup = true;
			},
		],
		[
			"the test connection is answered",
			() => {
				network.probe = answerTheProbe;
			},
		],
		[
			"the guard refuses for another reason",
			() => {
				network.probe = failWithError(new GuardedFetchError("request-failed"));
			},
		],
		[
			"the guard reports a timeout",
			() => {
				network.probe = failWithError(new GuardedFetchError("timeout"));
			},
		],
		[
			"the connection fails without the guard",
			() => {
				network.probe = failWithError(
					new TypeError("fetch failed", { cause: new Error("ECONNREFUSED") })
				);
			},
		],
		[
			"the check throws before it connects",
			() => {
				network.probe = () => {
					throw new Error("thrown synchronously");
				};
			},
		],
	])("fails, and every request is refused, when %s", async (_label, arrange) => {
		arrange();
		const target = await listedServer();
		expect(await outcomeOf(guardedFetch(`${target.origin}/`))).toBe(
			"guard-unavailable"
		);
		expect(target.connections).toBe(0);
		expect(logged("error")).toBe(1);
		expect(logged("info")).toBe(0);
	});

	it("fails when the test connection hangs until its own time limit", async () => {
		network.probe = (_real, signal) =>
			new Promise((_resolve, reject) => {
				signal?.addEventListener("abort", () => reject(signal.reason));
			});
		const target = await listedServer();
		expect(await outcomeWithin(guardedFetch(`${target.origin}/`), 9000)).toBe(
			"guard-unavailable"
		);
		expect(target.connections).toBe(0);
	}, 15_000);

	it("fails when the test connection hangs and ignores its time limit", async () => {
		network.probe = () => new Promise(() => undefined);
		const target = await listedServer();
		expect(await outcomeWithin(guardedFetch(`${target.origin}/`), 9000)).toBe(
			"guard-unavailable"
		);
		expect(target.connections).toBe(0);
	}, 15_000);
});

describe("after a failed check, every request is refused before any network activity", () => {
	beforeEach(() => {
		network.probe = answerTheProbe;
	});

	it("refuses listed and unlisted origins without resolving or connecting", async () => {
		const target = await listedServer();
		const dns = countingLookup(lookupReturning("203.0.113.7"));
		for (const url of [`${target.origin}/`, "https://model.example/v1"]) {
			expect(
				await outcomeOf(guardedFetch(url, undefined, { lookup: dns.lookup }))
			).toBe("guard-unavailable");
		}
		expect(dns.calls).toHaveLength(0);
		expect(target.connections).toBe(0);
		expect(network.calls).toBe(1);
	});

	it("refuses with the unreachable text, naming no address, key or body", async () => {
		await guardedFetch("https://probe.example/").catch(() => undefined);
		const error = await guardedFetch("https://secret-host.example:8443/p?q=1", {
			method: "POST",
			headers: { authorization: `Bearer ${KEY}` },
			body: "secret-body-text",
		}).then(
			() => new Error("let through"),
			(caught: unknown) => caught as GuardedFetchError
		);
		expect(error.message).toBe(NOT_REACHABLE_MESSAGE);
		const everything = [error.message, String(error), JSON.stringify(error)];
		for (const secret of ["secret-host", "8443", KEY, "secret-body-text"]) {
			expect(everything.join("\n")).not.toContain(secret);
		}
	});

	it("keeps refusing a caller that catches and retries, even once the guard would work", async () => {
		const target = await listedServer();
		for (let attempt = 0; attempt < 3; attempt += 1) {
			expect(await outcomeOf(guardedFetch(`${target.origin}/`))).toBe(
				"guard-unavailable"
			);
		}
		network.probe = undefined;
		expect(await outcomeOf(guardedFetch(`${target.origin}/`))).toBe(
			"guard-unavailable"
		);
		expect(network.calls).toBe(1);
		expect(target.connections).toBe(0);
		expect(logged("error")).toBe(1);
	});

	it("keeps the verdict for a fresh copy of the module, without checking or logging again", async () => {
		const target = await listedServer();
		await guardedFetch(`${target.origin}/`).catch(() => undefined);
		vi.resetModules();
		const fresh = await import("@/lib/models/guarded-fetch");
		network.probe = undefined;
		expect(await outcomeOf(fresh.guardedFetch(`${target.origin}/`))).toBe(
			"guard-unavailable"
		);
		expect(network.calls).toBe(1);
		expect(logged("error")).toBe(1);
	});

	it("refuses the connection test, the ranking and the AI SDK providers", async () => {
		const target = await listedServer();
		const connection: ModelConnectionAccess = {
			type: "OLLAMA",
			baseUrl: target.origin,
			apiKey: KEY,
		};
		const tested = await testConnection(connection);
		expect(tested).toMatchObject({ ok: false, message: NOT_REACHABLE_MESSAGE });
		const ranked = await rankCandidates({
			candidates: [{ id: "t1", name: "T", summary: "S", goals: ["g"] }],
			claim: "A claim",
			connection,
			deadline: Date.now() + 5000,
			model: "clef-flash",
		});
		expect(ranked).toBeNull();
		const chat = await generateText({
			model: chatModelFor(connection, "some-model"),
			prompt: "hi",
			maxRetries: 0,
		}).then(
			() => "answered",
			(error: unknown) => String(error)
		);
		expect(chat).not.toBe("answered");
		expect(chat).not.toContain(KEY);
		expect(target.connections).toBe(0);
		expect(logged("error")).toBe(1);
	});
});

describe("a request that arrives while the check runs waits for its verdict", () => {
	async function concurrentRequests(target: CountingServer) {
		const pending = [1, 2, 3].map((n) =>
			outcomeOf(guardedFetch(`${target.origin}/r${n}`))
		);
		await sleep(150);
		return { pending, connections: target.connections, calls: network.calls };
	}

	it("lets every waiting request through once the check passes, after one check", async () => {
		const held = gate();
		network.probe = holdUntil(held.opened);
		const target = await listedServer();
		const { pending, connections, calls } = await concurrentRequests(target);
		expect({ connections, calls }).toEqual({ connections: 0, calls: 1 });
		held.open();
		expect(await Promise.all(pending)).toEqual(
			new Array(3).fill("let through")
		);
		expect(target.hits).toHaveLength(3);
		expect(logged("info")).toBe(1);
	});

	it("refuses every waiting request once the check fails, after one check", async () => {
		const held = gate();
		network.probe = async () => {
			await held.opened;
			return new Response("reached");
		};
		const target = await listedServer();
		const { pending, connections, calls } = await concurrentRequests(target);
		expect({ connections, calls }).toEqual({ connections: 0, calls: 1 });
		held.open();
		expect(await Promise.all(pending)).toEqual(
			new Array(3).fill("guard-unavailable")
		);
		expect(target.connections).toBe(0);
		expect(logged("error")).toBe(1);
	});
});

describe("register() at server start", () => {
	function nodeServer() {
		vi.stubEnv("NEXT_RUNTIME", "nodejs");
		vi.stubEnv("NEXT_PHASE", "phase-production-server");
	}

	it.each<[string, string, string]>([
		["next build", "nodejs", "phase-production-build"],
		["the edge runtime", "edge", "phase-production-server"],
		["an unset runtime", "", "phase-production-server"],
	])("does nothing during %s, and the first request still checks", async (_label, runtime, phase) => {
		vi.stubEnv("NEXT_RUNTIME", runtime);
		vi.stubEnv("NEXT_PHASE", phase);
		network.probe = answerTheProbe;
		await register();
		expect(network.calls).toBe(0);
		expect(logs.entries).toHaveLength(0);
		expect(await outcomeOf(guardedFetch("https://model.example/"))).toBe(
			"guard-unavailable"
		);
		expect(network.calls).toBe(1);
	});

	it("checks once, and neither a second register() nor a request checks again", async () => {
		nodeServer();
		const target = await listedServer();
		await register();
		await register();
		expect(network.calls).toBe(1);
		await guardedFetch(`${target.origin}/`);
		expect(network.calls).toBe(2);
		expect(logged("info")).toBe(1);
	});

	it("switches the guard off for requests when its check fails", async () => {
		nodeServer();
		network.probe = answerTheProbe;
		const target = await listedServer();
		await register();
		expect(await outcomeOf(guardedFetch(`${target.origin}/`))).toBe(
			"guard-unavailable"
		);
		expect(target.connections).toBe(0);
		expect(logged("error")).toBe(1);
	});

	it("shares one check with a request that arrives while it runs", async () => {
		nodeServer();
		const held = gate();
		network.probe = holdUntil(held.opened);
		const target = await listedServer();
		const starting = register();
		const request = outcomeOf(guardedFetch(`${target.origin}/`));
		await sleep(100);
		expect(target.connections).toBe(0);
		held.open();
		await starting;
		expect(await request).toBe("let through");
		expect(network.calls).toBe(2);
	});
});

describe("register() when the check cannot run", () => {
	afterEach(() => {
		vi.doUnmock("@/lib/models/guard-self-check");
		vi.resetModules();
	});

	it("switches the guard off and logs one error when the check cannot be loaded", async () => {
		vi.stubEnv("NEXT_RUNTIME", "nodejs");
		vi.doMock("@/lib/models/guard-self-check", () => {
			throw new Error("the check could not be loaded");
		});
		vi.resetModules();
		const fresh = await import("@/instrumentation");
		await expect(fresh.register()).resolves.toBeUndefined();
		expect(logged("error")).toBe(1);
		expect(await outcomeOf(guardedFetch("https://model.example/"))).toBe(
			"guard-unavailable"
		);
		expect(logged("error")).toBe(1);
	});

	it("switches the guard off and logs one error when the check throws", async () => {
		vi.stubEnv("NEXT_RUNTIME", "nodejs");
		vi.doMock("@/lib/models/guard-self-check", async (importOriginal) => ({
			...(await importOriginal()),
			ensureGuardSelfCheck: () => Promise.reject(new Error("the check threw")),
		}));
		vi.resetModules();
		const fresh = await import("@/instrumentation");
		await expect(fresh.register()).resolves.toBeUndefined();
		const freshFetch = await import("@/lib/models/guarded-fetch");
		expect(
			await outcomeOf(freshFetch.guardedFetch("https://model.example/"))
		).toBe("guard-unavailable");
		expect(logged("error")).toBe(1);
		expect(network.calls).toBe(0);
	});

	it("refuses requests when the check throws on the first request, without register()", async () => {
		vi.doMock("@/lib/models/guard-self-check", async (importOriginal) => ({
			...(await importOriginal()),
			ensureGuardSelfCheck: () => Promise.reject(new Error("the check threw")),
		}));
		vi.resetModules();
		const freshFetch = await import("@/lib/models/guarded-fetch");
		const target = await listedServer();
		for (let attempt = 0; attempt < 2; attempt += 1) {
			expect(
				await outcomeOf(freshFetch.guardedFetch(`${target.origin}/`))
			).toBe("guard-unavailable");
		}
		expect(target.connections).toBe(0);
	});
});
