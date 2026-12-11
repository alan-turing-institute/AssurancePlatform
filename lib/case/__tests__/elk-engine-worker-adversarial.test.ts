/**
 * The worker engine never leaves a layout waiting on a worker that will not
 * answer, and gives the same layout as the calling-thread engine.
 *
 * "In-process" workers run ELK's own worker script on this thread behind the
 * Worker interface, copying every message both ways as a real worker does,
 * so the worker path is exercised for real; "silent"
 * workers accept messages and never answer, like a worker whose script
 * failed to load.
 */

import { createRequire } from "node:module";
import type { ElkNode } from "elkjs/lib/elk-api";
import { describe, expect, it, vi } from "vitest";
import {
	ELK_LAYOUT_CASE_EDGES,
	ELK_LAYOUT_CASE_NODES,
	ELK_LAYOUT_CASE_POSITIONS,
	positionsById,
} from "@/src/__tests__/fixtures/layout-engine-case";
import type { ElkEngine } from "../elk-engine";
import { engine as bundledEngine } from "../elk-engine-bundled";
import { createWorkerEngine } from "../elk-engine-worker";

const selected = vi.hoisted(() => ({
	engine: undefined as Promise<ElkEngine> | undefined,
}));

vi.mock("@/lib/case/elk-engine", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/case/elk-engine")>()),
	getElkEngine: () => selected.engine,
}));

interface ElkScriptWorker {
	onmessage: (event: { data: unknown }) => void;
	postMessage(message: unknown): void;
}

const { Worker: ElkScriptWorkerClass } = createRequire(import.meta.url)(
	"elkjs/lib/elk-worker.js"
) as { Worker: new () => ElkScriptWorker };

class TestWorker extends EventTarget {
	onmessage: ((event: { data: unknown }) => void) | null = null;
	postMessage(_message: unknown) {
		// A silent worker never answers.
	}
	terminate() {
		// Nothing to release.
	}
	fail() {
		this.dispatchEvent(new Event("error"));
	}
}

class InProcessWorker extends TestWorker {
	private readonly script = new ElkScriptWorkerClass();
	constructor() {
		super();
		this.script.onmessage = (event) =>
			this.onmessage?.({ data: structuredClone(event.data) });
	}
	override postMessage(message: unknown) {
		this.script.postMessage(structuredClone(message));
	}
}

function harness(makeWorker: () => TestWorker) {
	const workers: TestWorker[] = [];
	const fallbackLayout = vi.fn((graph: ElkNode) => bundledEngine.layout(graph));
	const loadFallback = vi.fn(async () => ({ layout: fallbackLayout }));
	const engine = createWorkerEngine(() => {
		const worker = makeWorker();
		workers.push(worker);
		return worker as unknown as Worker;
	}, loadFallback);
	return { engine, workers, fallbackLayout, loadFallback };
}

function graph(): ElkNode {
	return {
		id: "root",
		layoutOptions: { "elk.algorithm": "layered" },
		children: [
			{ id: "a", width: 40, height: 20 },
			{ id: "b", width: 40, height: 20 },
		],
		edges: [{ id: "a-b", sources: ["a"], targets: ["b"] }],
	};
}

function brokenGraph(): ElkNode {
	return { ...graph(), edges: [{ id: "a-x", sources: ["a"], targets: ["x"] }] };
}

function childPositions(node: ElkNode) {
	return (node.children ?? []).map(({ id, x, y }) => ({ id, x, y }));
}

/** Fails the test quickly instead of waiting for the test timeout. */
function within<T>(promise: Promise<T>, ms = 3000): Promise<T> {
	return Promise.race([
		promise,
		new Promise<never>((_, reject) => {
			setTimeout(() => reject(new Error(`still waiting after ${ms} ms`)), ms);
		}),
	]);
}

const expected = async () =>
	childPositions(await bundledEngine.layout(graph()));

describe("worker ELK engine", () => {
	it("re-runs every in-flight layout on the calling thread when the worker errors before answering, and sends later layouts there", async () => {
		const { engine, workers, fallbackLayout } = harness(() => new TestWorker());
		const inFlight = [1, 2, 3].map(() => engine.layout(graph()));
		workers[0]?.fail();

		const results = await within(Promise.all(inFlight));
		const later = await within(engine.layout(graph()));

		const want = await expected();
		for (const result of [...results, later]) {
			expect(childPositions(result)).toEqual(want);
		}
		expect(workers).toHaveLength(1);
		expect(fallbackLayout).toHaveBeenCalledTimes(4);
	});

	it("hands a layout to the calling thread when a worker that has answered before fails mid-layout", async () => {
		const { engine, workers, fallbackLayout } = harness(
			() => new InProcessWorker()
		);
		await within(engine.layout(graph()));
		expect(fallbackLayout).not.toHaveBeenCalled();

		const second = engine.layout(graph());
		workers[0]?.fail();

		expect(childPositions(await within(second))).toEqual(await expected());
		expect(fallbackLayout).toHaveBeenCalledTimes(1);
	});

	it("lays out on the calling thread when the worker cannot be constructed, and does not try again", async () => {
		const makeWorker = vi.fn((): TestWorker => {
			throw new Error("Workers are blocked here");
		});
		const { engine, fallbackLayout } = harness(makeWorker);

		const want = await expected();
		expect(childPositions(await within(engine.layout(graph())))).toEqual(want);
		expect(childPositions(await within(engine.layout(graph())))).toEqual(want);
		expect(makeWorker).toHaveBeenCalledTimes(1);
		expect(fallbackLayout).toHaveBeenCalledTimes(2);
	});

	it("passes an ordinary layout error to the caller and keeps using the worker", async () => {
		const { engine, workers, loadFallback } = harness(
			() => new InProcessWorker()
		);

		await expect(within(engine.layout(brokenGraph()))).rejects.toBeDefined();
		expect(childPositions(await within(engine.layout(graph())))).toEqual(
			await expected()
		);
		expect(loadFallback).not.toHaveBeenCalled();
		expect(workers).toHaveLength(1);
	});

	it("gives the case the same positions through the worker as on the calling thread", async () => {
		const { getLayoutedElements } = await import("../layout-helper");
		const layoutWith = async (engine: ElkEngine) => {
			selected.engine = Promise.resolve(engine);
			const result = await getLayoutedElements(
				ELK_LAYOUT_CASE_NODES,
				ELK_LAYOUT_CASE_EDGES,
				{ direction: "TB" }
			);
			return positionsById(result.nodes);
		};
		const worker = harness(() => new InProcessWorker());

		expect(await within(layoutWith(worker.engine))).toEqual(
			ELK_LAYOUT_CASE_POSITIONS
		);
		expect(await layoutWith(bundledEngine)).toEqual(ELK_LAYOUT_CASE_POSITIONS);
		expect(worker.workers).toHaveLength(1);
		expect(worker.loadFallback).not.toHaveBeenCalled();
	});
});
