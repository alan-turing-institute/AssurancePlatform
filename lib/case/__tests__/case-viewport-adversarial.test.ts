import { describe, expect, it, vi } from "vitest";
import { caseViewport } from "@/lib/case/case-viewport";

// The shared component set-up replaces the canvas library with stand-ins;
// the bounds arithmetic here needs the real one.
vi.mock("reactflow", async (importOriginal) => ({
	...(await importOriginal<typeof import("reactflow")>()),
}));

/**
 * The choice between fitting the whole case and showing its goal, checked at
 * the half-size boundary, without a goal, and against the zoom the canvas
 * library's own fit would use (fit padding 0.1).
 */

const CANVAS = { width: 1100, height: 800 };
const GOAL = { x: 840, y: 0, width: 320, height: 120 };

function wide(width: number) {
	return { x: 0, y: 0, width, height: 100 };
}

/** The zoom at which the library's fit shows the whole of `bounds`. */
function libraryFitZoom(bounds: { height: number; width: number }) {
	return Math.min(
		CANVAS.width / (bounds.width * 1.1),
		CANVAS.height / (bounds.height * 1.1)
	);
}

describe("caseViewport at the half-size boundary", () => {
	it("fits a case that fits at exactly half size", () => {
		const bounds = wide(2000);
		expect(libraryFitZoom(bounds)).toBe(0.5);

		const result = caseViewport(bounds, GOAL, CANVAS, "TB");

		expect(result.viewport).toBeNull();
		expect(result.minZoom).toBe(0.5);
	});

	it("shows the goal of a case that needs just under half size", () => {
		const bounds = wide(2010);
		expect(libraryFitZoom(bounds)).toBeLessThan(0.5);

		const result = caseViewport(bounds, GOAL, CANVAS, "TB");

		expect(result.viewport?.zoom).toBe(0.75);
		expect(result.minZoom).toBeCloseTo(libraryFitZoom(bounds), 10);
	});
});

describe("caseViewport for a case too large to fit at half size", () => {
	const bounds = wide(40_000);

	it("lets the view zoom out exactly as far as the library's fit of the whole case", () => {
		const result = caseViewport(bounds, GOAL, CANVAS, "LR");
		expect(result.minZoom).toBeCloseTo(libraryFitZoom(bounds), 10);
	});

	it("fits the whole case when there is no goal, still able to zoom out that far", () => {
		const result = caseViewport(bounds, undefined, CANVAS, "TB");

		expect(result.viewport).toBeNull();
		expect(result.minZoom).toBeCloseTo(libraryFitZoom(bounds), 10);
	});

	it("top-to-bottom puts the goal centred across, in the top quarter", () => {
		const view = caseViewport(bounds, GOAL, CANVAS, "TB").viewport;
		const zoom = view?.zoom ?? 0;
		const left = (view?.x ?? 0) + GOAL.x * zoom;
		const top = (view?.y ?? 0) + GOAL.y * zoom;

		expect(left + (GOAL.width * zoom) / 2).toBeCloseTo(CANVAS.width / 2, 6);
		expect(top).toBeGreaterThanOrEqual(0);
		expect(top).toBeLessThanOrEqual(CANVAS.height / 4);
	});

	it("left-to-right puts the goal centred vertically, in the left quarter", () => {
		const view = caseViewport(bounds, GOAL, CANVAS, "LR").viewport;
		const zoom = view?.zoom ?? 0;
		const left = (view?.x ?? 0) + GOAL.x * zoom;
		const top = (view?.y ?? 0) + GOAL.y * zoom;

		expect(top + (GOAL.height * zoom) / 2).toBeCloseTo(CANVAS.height / 2, 6);
		expect(left).toBeGreaterThanOrEqual(0);
		expect(left).toBeLessThanOrEqual(CANVAS.width / 4);
	});
});
