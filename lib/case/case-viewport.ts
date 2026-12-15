import { getViewportForBounds, type Rect, type Viewport } from "reactflow";
import type { LayoutDirection } from "./layout-helper";

const DEFAULT_MIN_ZOOM = 0.5;
const GOAL_ZOOM = 0.75;
// Keep the card clear of the fixed header and bottom toolbar.
const EDGE_INSET = 96;

export function caseViewport(
	bounds: Rect,
	goal: Rect | undefined,
	canvas: Pick<Rect, "width" | "height">,
	direction: LayoutDirection
): { minZoom: number; viewport: Viewport | null } {
	// Cap the padded fit at the normal minimum. Larger diagrams can zoom
	// out exactly as far as React Flow's fit button needs.
	const { zoom: minZoom } = getViewportForBounds(
		bounds,
		canvas.width,
		canvas.height,
		0,
		DEFAULT_MIN_ZOOM
	);
	if (minZoom === DEFAULT_MIN_ZOOM || !goal) {
		return { minZoom, viewport: null };
	}

	const spaceX = canvas.width - goal.width * GOAL_ZOOM;
	const spaceY = canvas.height - goal.height * GOAL_ZOOM;
	let left = spaceX / 2;
	let top = spaceY / 2;
	switch (direction) {
		case "TB":
			top = Math.min(top, EDGE_INSET);
			break;
		case "BT":
			top = Math.max(top, spaceY - EDGE_INSET);
			break;
		case "LR":
			left = Math.min(left, EDGE_INSET);
			break;
		case "RL":
			left = Math.max(left, spaceX - EDGE_INSET);
			break;
		default:
			break;
	}
	return {
		minZoom,
		viewport: {
			x: left - goal.x * GOAL_ZOOM,
			y: top - goal.y * GOAL_ZOOM,
			zoom: GOAL_ZOOM,
		},
	};
}
