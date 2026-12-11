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

describe("getElkEngine in a runtime that is not a browser", () => {
	it("runs the layout on the calling thread where Worker exists but there is no window", async () => {
		vi.stubGlobal("Worker", class {});
		vi.stubGlobal("window", undefined);
		const { getElkEngine } = await import("../elk-engine");
		const { engine } = await import("../elk-engine-bundled");

		expect(await getElkEngine()).toBe(engine);
	});
});

describe("getElkEngine after a failed load", () => {
	it("tries to load the engine again on the next call", async () => {
		vi.stubGlobal("Worker", class {});
		let attempts = 0;
		const recovered = { layout: vi.fn() };
		vi.doMock("../elk-engine-worker", () => {
			attempts += 1;
			if (attempts === 1) {
				throw new Error("The chunk could not be downloaded");
			}
			return { engine: recovered };
		});
		const { getElkEngine } = await import("../elk-engine");

		await expect(getElkEngine()).rejects.toThrow();
		expect(await getElkEngine()).toBe(recovered);
		vi.doUnmock("../elk-engine-worker");
	});
});
