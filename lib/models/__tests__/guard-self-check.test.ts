import { generateText } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type LogEntry, resetLogSink, setLogSink } from "@/lib/logger";
import { chatModelFor } from "../adapters";
import { rankCandidates } from "../clef";
import { testConnection } from "../connection-test";
import { ensureGuardSelfCheck } from "../guard-self-check";
import { guardState, resetGuardState } from "../guard-state";
import { GuardedFetchError, guardedFetch } from "../guarded-fetch";

const network = vi.hoisted(() => ({ calls: 0 }));
const letsEverythingThrough = vi.hoisted(() => ({ on: false }));

vi.mock("@/lib/models/address-checks", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@/lib/models/address-checks")>();
	return {
		...actual,
		isBlockedAddress: (address: string) =>
			letsEverythingThrough.on ? false : actual.isBlockedAddress(address),
	};
});

vi.mock("@/lib/models/real-undici", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@/lib/models/real-undici")>();
	return {
		...actual,
		fetch: (...args: Parameters<typeof actual.fetch>) => {
			network.calls += 1;
			return actual.fetch(...args);
		},
	};
});

const PUBLIC_ADDRESS = "https://models.example.test";
const NAMES_ADDRESS = /example|secret/;

let entries: LogEntry[] = [];

beforeEach(() => {
	resetGuardState();
	entries = [];
	vi.stubEnv("LOG_LEVEL", "debug");
	setLogSink((entry) => entries.push(entry));
});

afterEach(() => {
	letsEverythingThrough.on = false;
	resetLogSink();
	vi.unstubAllEnvs();
	resetGuardState();
});

// No retry on any of these: each asserts the outcome of the single check run for the process, so a second attempt would not show a first-run failure.
describe("the address guard's start-up check", () => {
	it("leaves user-supplied addresses on when the guard refuses the probe", {
		retry: 0,
	}, async () => {
		await ensureGuardSelfCheck();

		expect(guardState().disabled).toBe(false);
		expect(entries.filter((entry) => entry.level === "error")).toEqual([]);
		await expect(guardedFetch("https://127.0.0.1:1/")).rejects.toMatchObject({
			code: "blocked-address",
		});
	});

	it("switches every caller off, with one error, when the guard lets the probe through", {
		retry: 0,
	}, async () => {
		await ensureGuardSelfCheck({ isBlocked: () => false });
		await ensureGuardSelfCheck();
		const callsAfterCheck = network.calls;

		expect(guardState().disabled).toBe(true);
		expect(entries.filter((entry) => entry.level === "error")).toHaveLength(1);

		await expect(
			guardedFetch(`${PUBLIC_ADDRESS}/models`)
		).rejects.toMatchObject({ code: "guard-unavailable" });

		const tested = await testConnection({
			type: "OLLAMA",
			baseUrl: PUBLIC_ADDRESS,
			apiKey: null,
		});
		expect(tested.ok).toBe(false);

		const model = chatModelFor(
			{ type: "OLLAMA", baseUrl: PUBLIC_ADDRESS, apiKey: null },
			"any-model"
		);
		await expect(
			generateText({ model, prompt: "hi", maxRetries: 0 })
		).rejects.toBeDefined();

		const ranked = await rankCandidates({
			candidates: [{ id: "t1", name: "T", summary: "S", goals: [] }],
			claim: "A claim.",
			connection: {
				type: "OPENROUTER",
				baseUrl: PUBLIC_ADDRESS,
				apiKey: "sk-test-secret-key",
			},
			deadline: Date.now() + 10_000,
			model: "ranker",
		});
		expect(ranked).toBeNull();

		expect(network.calls).toBe(callsAfterCheck);
	});

	it("is run by the first request when start-up never ran it, and logs that it passed", {
		retry: 0,
	}, async () => {
		expect(guardState().verdict).toBeUndefined();

		await expect(guardedFetch("https://127.0.0.1:1/")).rejects.toMatchObject({
			code: "blocked-address",
		});

		expect(guardState().verdict).toBeDefined();
		expect(guardState().disabled).toBe(false);
		expect(entries.filter((entry) => entry.level === "info")).toHaveLength(1);
	});

	it("refuses the first request when start-up never ran the check and the guard fails it", {
		retry: 0,
	}, async () => {
		letsEverythingThrough.on = true;

		await expect(
			guardedFetch(`${PUBLIC_ADDRESS}/models`)
		).rejects.toMatchObject({ code: "guard-unavailable" });

		expect(guardState().disabled).toBe(true);
		expect(entries.filter((entry) => entry.level === "error")).toHaveLength(1);
	});

	it("refuses with fixed text that names no address", {
		retry: 0,
	}, async () => {
		await ensureGuardSelfCheck({ isBlocked: () => false });

		const refusal = await guardedFetch(`${PUBLIC_ADDRESS}/secret-path`).catch(
			(error: unknown) => error
		);

		expect(refusal).toBeInstanceOf(GuardedFetchError);
		expect((refusal as GuardedFetchError).message).not.toMatch(NAMES_ADDRESS);
	});
});
