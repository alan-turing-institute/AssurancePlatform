import type { ElkNode } from "elkjs/lib/elk-api";
import { describe, expect, it, vi } from "vitest";
import { createWorkerEngine } from "../elk-engine-worker";

const graph: ElkNode = { id: "root", children: [] };
const laidOut: ElkNode = { id: "root", children: [], x: 1 };

/** A worker that never answers; tests make it fail by dispatching "error". */
class SilentWorker extends EventTarget {
	onmessage: unknown = null;
	postMessage() {
		// No reply: the layout stays pending until the worker errors.
	}
	terminate = vi.fn();
}

describe("the worker layout engine", () => {
	it.each([
		"error",
		"messageerror",
	])("terminates the worker on a %s event", async (type) => {
		const worker = new SilentWorker();
		const fallback = { layout: vi.fn().mockResolvedValue(laidOut) };
		const engine = createWorkerEngine(
			() => worker as unknown as Worker,
			async () => fallback
		);

		const result = engine.layout(graph);
		worker.dispatchEvent(new Event(type));

		expect(await result).toBe(laidOut);
		expect(worker.terminate).toHaveBeenCalledTimes(1);
	});

	it("runs the pending layout on the fallback when the worker errors", async () => {
		const worker = new SilentWorker();
		const fallback = { layout: vi.fn().mockResolvedValue(laidOut) };
		const engine = createWorkerEngine(
			() => worker as unknown as Worker,
			async () => fallback
		);

		const result = engine.layout(graph);
		worker.dispatchEvent(new Event("error"));

		expect(await result).toBe(laidOut);
		expect(fallback.layout).toHaveBeenCalledWith(graph);
	});

	it("keeps using the fallback once the worker has failed", async () => {
		const worker = new SilentWorker();
		const fallback = { layout: vi.fn().mockResolvedValue(laidOut) };
		const makeWorker = vi.fn(() => worker as unknown as Worker);
		const engine = createWorkerEngine(makeWorker, async () => fallback);

		const first = engine.layout(graph);
		worker.dispatchEvent(new Event("error"));
		await first;
		await engine.layout(graph);

		expect(makeWorker).toHaveBeenCalledTimes(1);
		expect(fallback.layout).toHaveBeenCalledTimes(2);
	});

	it("uses the fallback when the worker cannot be constructed", async () => {
		const fallback = { layout: vi.fn().mockResolvedValue(laidOut) };
		const engine = createWorkerEngine(
			() => {
				throw new Error("no workers here");
			},
			async () => fallback
		);

		expect(await engine.layout(graph)).toBe(laidOut);
	});
});
