/**
 * Which ELK engine a layout uses, and when elkjs is loaded at all.
 *
 * Every elkjs entry point is wrapped in a mock that records when the module
 * is evaluated and then hands back the real module, so these tests see
 * exactly which parts of elkjs a page pulls in, and when.
 */

import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ELK_LAYOUT_CASE_EDGES,
	ELK_LAYOUT_CASE_NODES,
	ELK_LAYOUT_CASE_POSITIONS,
	positionsById,
} from "@/src/__tests__/fixtures/layout-engine-case";

const loaded: string[] = [];

const ELK_ENTRY_POINTS = {
	elkjs: "elkjs",
	bundled: "elkjs/lib/elk.bundled.js",
	"worker-api": "elkjs/lib/elk-api",
};

/**
 * Registers the recording mocks afresh, so each test sees every evaluation
 * of an elkjs module rather than a result cached by an earlier test.
 */
function recordElkLoads() {
	for (const [name, path] of Object.entries(ELK_ENTRY_POINTS)) {
		vi.doMock(path, async (importOriginal) => {
			loaded.push(name);
			return await importOriginal();
		});
	}
}

async function layoutCase() {
	const { getLayoutedElements } = await import("@/lib/case/layout-helper");
	const result = await getLayoutedElements(
		ELK_LAYOUT_CASE_NODES,
		ELK_LAYOUT_CASE_EDGES,
		{ direction: "TB" }
	);
	return positionsById(result.nodes);
}

beforeEach(() => {
	vi.resetModules();
	loaded.length = 0;
	recordElkLoads();
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("ELK engine loading", () => {
	it("installs elkjs 0.12.2", () => {
		const require = createRequire(import.meta.url);
		expect(require("elkjs/package.json").version).toBe("0.12.2");
	});

	it("loads no part of elkjs when the layout helper and the canvas store are imported", async () => {
		await import("@/lib/case/layout-helper");
		await import("@/store/store");

		expect(loaded).toEqual([]);
	});

	it("loads the calling-thread engine on the first layout and gives the pinned positions", async () => {
		expect(await layoutCase()).toEqual(ELK_LAYOUT_CASE_POSITIONS);
		expect(await layoutCase()).toEqual(ELK_LAYOUT_CASE_POSITIONS);

		expect(loaded).toEqual(["bundled"]);
	});

	it("without web workers, returns the calling-thread engine and reuses it", async () => {
		const { getElkEngine } = await import("@/lib/case/elk-engine");
		const first = await getElkEngine();
		const second = await getElkEngine();
		const bundled = await import("@/lib/case/elk-engine-bundled");

		expect(first).toBe(bundled.engine);
		expect(second).toBe(first);
		expect(loaded).toEqual(["bundled"]);
	});

	it("with web workers, returns the worker engine, reuses it, and starts no worker before a layout", async () => {
		const WorkerSpy = vi.fn();
		vi.stubGlobal("Worker", WorkerSpy);
		const { getElkEngine } = await import("@/lib/case/elk-engine");
		const first = await getElkEngine();
		const second = await getElkEngine();
		const worker = await import("@/lib/case/elk-engine-worker");

		expect(first).toBe(worker.engine);
		expect(second).toBe(first);
		expect(WorkerSpy).not.toHaveBeenCalled();
		expect(loaded).toEqual(["worker-api"]);
	});

	it("when the browser cannot construct the worker, lays the case out on the calling thread with the pinned positions", async () => {
		const WorkerSpy = vi.fn(function blockedWorker() {
			throw new Error("Workers are blocked here");
		});
		vi.stubGlobal("Worker", WorkerSpy);

		expect(await layoutCase()).toEqual(ELK_LAYOUT_CASE_POSITIONS);
		expect(await layoutCase()).toEqual(ELK_LAYOUT_CASE_POSITIONS);
		expect(WorkerSpy).toHaveBeenCalledTimes(1);
	});
});
