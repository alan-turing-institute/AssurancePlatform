/**
 * A small case graph for layout tests: a goal with a side-attached context,
 * a strategy, two claims and their evidence. Its laid-out positions are
 * pinned in ELK_LAYOUT_CASE_POSITIONS, taken from the calling-thread engine
 * before layouts could run in a web worker, so any engine or ELK version
 * that moves a node shows up as a changed position.
 */

import type { Edge, Node } from "reactflow";

function caseNode(id: string, type: string, attachedTo?: string): Node {
	return {
		id,
		type,
		position: { x: 0, y: 0 },
		data: attachedTo ? { name: id, attachedTo } : { name: id },
	};
}

export const ELK_LAYOUT_CASE_NODES: Node[] = [
	caseNode("G1", "goal"),
	caseNode("C1", "context", "G1"),
	caseNode("S1", "strategy"),
	caseNode("P1", "property"),
	caseNode("P2", "property"),
	caseNode("E1", "evidence"),
	caseNode("E2", "evidence"),
];

export const ELK_LAYOUT_CASE_EDGES: Edge[] = [
	{ id: "G1-C1", source: "G1", target: "C1" },
	{ id: "G1-S1", source: "G1", target: "S1" },
	{ id: "S1-P1", source: "S1", target: "P1" },
	{ id: "S1-P2", source: "S1", target: "P2" },
	{ id: "P1-E1", source: "P1", target: "E1" },
	{ id: "P2-E2", source: "P2", target: "E2" },
];

/** Node id -> laid-out position for a top-to-bottom layout of the case. */
export const ELK_LAYOUT_CASE_POSITIONS: Record<
	string,
	{ x: number; y: number }
> = {
	G1: { x: 22, y: 12 },
	C1: { x: 362, y: 17 },
	S1: { x: 192, y: 192 },
	P1: { x: 12, y: 362 },
	P2: { x: 372, y: 362 },
	E1: { x: 12, y: 522 },
	E2: { x: 372, y: 522 },
};

const round = (value: number) => Math.round(value * 1000) / 1000;

/** Node id -> position, rounded to absorb floating-point noise. */
export function positionsById(
	nodes: Node[]
): Record<string, { x: number; y: number }> {
	return Object.fromEntries(
		nodes.map((node) => [
			node.id,
			{ x: round(node.position.x), y: round(node.position.y) },
		])
	);
}
