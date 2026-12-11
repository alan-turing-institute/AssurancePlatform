import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { testConnection } from "@/lib/models/connection-test";
import { guardedFetch } from "@/lib/models/guarded-fetch";
import {
	type CountingServer,
	captureLogs,
	json,
	type LogCapture,
	lookupReturning,
	startServer,
} from "@/src/__tests__/utils/model-adversarial-kit";

/**
 * A runtime can answer the module name `undici` with its own copy, which
 * ignores the guard's resolver. Here the name answers with such a copy: one
 * whose agent drops the resolver and whose fetch is counted. The guard must
 * not use it, so its checks still hold and the copy is never called.
 */

const substitute = vi.hoisted(() => ({ fetchCalls: 0, agents: 0 }));

vi.mock("undici", async (importOriginal) => {
	const real = await importOriginal<typeof import("undici")>();
	class ResolverIgnoringAgent extends real.Agent {
		constructor() {
			super();
			substitute.agents += 1;
		}
	}
	const realFetch = real.fetch as (...args: unknown[]) => Promise<unknown>;
	return {
		...real,
		Agent: ResolverIgnoringAgent,
		fetch: (...args: unknown[]) => {
			substitute.fetchCalls += 1;
			return realFetch(...args);
		},
	};
});

let target: CountingServer;
let logs: LogCapture;

beforeEach(async () => {
	substitute.fetchCalls = 0;
	substitute.agents = 0;
	target = await startServer((_hit, response) =>
		json(response, { models: [] })
	);
	vi.stubEnv("TEA_MODELS_LOCAL_ADDRESSES", target.origin);
	logs = captureLogs((name, value) => vi.stubEnv(name, value));
});

afterEach(async () => {
	logs.stop();
	vi.unstubAllEnvs();
	await target.close();
});

// No retry: the self-check runs once per process, so a second attempt would not exercise it.
it("still refuses a name that resolves to loopback when the module name is substituted", {
	retry: 0,
}, async () => {
	const outcome = await guardedFetch(
		`https://model.example:${target.port}/`,
		undefined,
		{ lookup: lookupReturning("127.0.0.1"), timeoutMs: 2000 }
	).then(
		() => "let through",
		(error: { code?: string }) => error.code
	);
	expect(outcome).toBe("blocked-address");
	expect(target.connections).toBe(0);
	expect(substitute).toEqual({ fetchCalls: 0, agents: 0 });
	expect(logs.entries.filter((entry) => entry.level === "error")).toHaveLength(
		0
	);
});

it("reaches a listed origin through the installed package, not the substitute", async () => {
	const response = await guardedFetch(`${target.origin}/api/tags`);
	expect(response.status).toBe(200);
	const tested = await testConnection({
		type: "OLLAMA",
		baseUrl: target.origin,
		apiKey: null,
	});
	expect(tested.ok).toBe(true);
	expect(target.hits).toHaveLength(2);
	expect(substitute).toEqual({ fetchCalls: 0, agents: 0 });
});
