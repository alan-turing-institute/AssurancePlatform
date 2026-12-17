import { act, renderHook } from "@testing-library/react";
import type { Node } from "reactflow";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useCaseViewport } from "../use-case-viewport";

const canvas = { width: 1100, height: 660 };
const fitView = vi.fn();
const setViewport = vi.fn();
let measured = false;

vi.mock("reactflow", async (importOriginal) => ({
	...(await importOriginal<typeof import("reactflow")>()),
	useReactFlow: () => ({ fitView, setViewport, viewportInitialized: true }),
	useNodesInitialized: () => measured,
	useStore: (select: (size: typeof canvas) => number) => select(canvas),
}));

const goal: Node = {
	id: "g",
	type: "goal",
	position: { x: 0, y: 0 },
	width: 320,
	height: 120,
	data: {},
};
const claim = {
	...goal,
	id: "p",
	type: "property",
	position: { x: 3680, y: 300 },
};

describe("useCaseViewport", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		canvas.width = 1100;
		measured = true;
	});

	it("waits for measurements and uses the laid-out goal position once", () => {
		measured = false;
		const { rerender } = renderHook(
			(nodes: Node[]) => useCaseViewport(nodes, "TB"),
			{ initialProps: [goal] }
		);
		expect(fitView).not.toHaveBeenCalled();
		expect(setViewport).not.toHaveBeenCalled();

		measured = true;
		const nodes = [{ ...goal, position: { x: 800, y: 0 } }, claim];
		rerender(nodes);
		rerender([...nodes]);
		expect(setViewport).toHaveBeenCalledExactlyOnceWith({
			x: -170,
			y: 96,
			zoom: 0.75,
		});
	});

	it("keeps the last minimum zoom while new cards are being measured", () => {
		const { result, rerender } = renderHook(
			(nodes: Node[]) => useCaseViewport(nodes, "LR"),
			{ initialProps: [goal, claim] }
		);
		expect(result.current.minZoom).toBeCloseTo(0.25);
		measured = false;
		rerender([goal, claim, { ...claim, id: "q" }]);
		expect(result.current.minZoom).toBeCloseTo(0.25);
	});

	it("updates the minimum on resize and collapse without refitting until asked", () => {
		const { result, rerender } = renderHook(
			(nodes: Node[]) => useCaseViewport(nodes, "LR"),
			{ initialProps: [goal, claim] }
		);
		expect(result.current.minZoom).toBeCloseTo(0.25);
		canvas.width = 550;
		rerender([goal, claim]);
		expect(result.current.minZoom).toBeCloseTo(0.125);
		rerender([goal, { ...claim, hidden: true }]);
		expect(result.current.minZoom).toBe(0.5);
		expect(setViewport).toHaveBeenCalledTimes(1);
		expect(fitView).not.toHaveBeenCalled();

		act(() => result.current.requestFit());
		expect(fitView).toHaveBeenCalledTimes(1);
	});
});
