import { describe, expect, it, vi } from "vitest";
import { caseViewport } from "../case-viewport";

// Use React Flow's real padding and zoom calculation.
vi.mock("reactflow", async () => await vi.importActual("reactflow"));

const canvas = { width: 1100, height: 660 };
const goal = { x: 5237, y: 12, width: 320, height: 120 };
const large = { x: 12, y: 12, width: 35_500, height: 15_100 };

describe("caseViewport", () => {
	it("keeps the normal fit and minimum for a small diagram", () => {
		expect(caseViewport(goal, goal, canvas, "TB")).toEqual({
			minZoom: 0.5,
			viewport: null,
		});
	});

	it("fits at exactly 0.5 including default padding", () => {
		const bounds = { ...goal, width: 2000 };
		expect(caseViewport(bounds, goal, canvas, "TB")).toEqual({
			minZoom: 0.5,
			viewport: null,
		});
	});

	it.each([
		["TB", 430, 96],
		["LR", 96, 285],
		["RL", 764, 285],
		["BT", 430, 474],
	] as const)("places the goal at the %s starting edge at 0.75", (direction, left, top) => {
		const { minZoom, viewport } = caseViewport(large, goal, canvas, direction);
		expect(minZoom).toBeCloseTo(canvas.width / (large.width * 1.1), 10);
		expect(viewport).toEqual({
			x: left - goal.x * 0.75,
			y: top - goal.y * 0.75,
			zoom: 0.75,
		});
	});

	it("uses the padded height when only the height needs less than 0.5", () => {
		const bounds = { ...goal, height: 2400 };
		const view = caseViewport(bounds, goal, canvas, "TB");
		expect(view.minZoom).toBeCloseTo(0.25);
		expect(view.viewport?.zoom).toBe(0.75);
	});

	it("fits a large diagram without a goal at the lowered minimum", () => {
		const view = caseViewport(large, undefined, canvas, "TB");
		expect(view.viewport).toBeNull();
		expect(view.minZoom).toBeCloseTo(canvas.width / (large.width * 1.1), 10);
	});
});
