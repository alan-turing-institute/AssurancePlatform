import { afterEach, describe, expect, it, vi } from "vitest";

const workerEngine = { layout: vi.fn() };
vi.mock("../elk-engine-worker", () => ({ engine: workerEngine }));

afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetModules();
});

describe("getElkEngine", () => {
	it("runs the layout on the calling thread where there is no web worker", async () => {
		vi.stubGlobal("Worker", undefined);
		const { getElkEngine } = await import("../elk-engine");
		const { engine } = await import("../elk-engine-bundled");

		expect(await getElkEngine()).toBe(engine);
	});

	it("runs the layout in a web worker where one exists", async () => {
		vi.stubGlobal("Worker", class {});
		const { getElkEngine } = await import("../elk-engine");

		expect(await getElkEngine()).toBe(workerEngine);
	});

	it("loads an engine once and reuses it", async () => {
		vi.stubGlobal("Worker", undefined);
		const { getElkEngine } = await import("../elk-engine");

		expect(await getElkEngine()).toBe(await getElkEngine());
	});
});
