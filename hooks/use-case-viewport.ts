"use client";

import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useState,
} from "react";
import {
	getNodesBounds,
	type Node,
	useNodesInitialized,
	useReactFlow,
	useStore,
} from "reactflow";
import { caseViewport } from "@/lib/case/case-viewport";
import type { LayoutDirection } from "@/lib/case/layout-helper";

export const CaseFitContext = createContext<(() => void) | null>(null);

// Shared cards outside the case editor keep their canvas's own fit behaviour.
export function useLayoutView() {
	const { fitView, getNodes, getEdges } = useReactFlow();
	const requestFit = useContext(CaseFitContext) ?? fitView;
	return { getNodes, getEdges, requestFit };
}

export function useCaseViewport(nodes: Node[], direction: LayoutDirection) {
	const { fitView, setViewport, viewportInitialized } = useReactFlow();
	const measured = useNodesInitialized();
	const width = useStore((state) => state.width);
	const height = useStore((state) => state.height);
	const [pending, setPending] = useState(true);
	const requestFit = useCallback(() => setPending(true), []);

	const view = useMemo(() => {
		if (!(measured && width && height)) {
			return null;
		}
		const visible = nodes.filter((node) => !node.hidden);
		const goal = visible.find((node) => node.type === "goal");
		return caseViewport(
			getNodesBounds(visible),
			goal && getNodesBounds([goal]),
			{ width, height },
			direction
		);
	}, [nodes, direction, measured, width, height]);

	// React Flow applies controlled nodes in its own effect. Fit after that
	// commit, and leave the current view alone on ordinary edits and resizes.
	useEffect(() => {
		if (!(pending && viewportInitialized && view)) {
			return;
		}
		if (view.viewport) {
			setViewport(view.viewport);
		} else {
			fitView({ minZoom: view.minZoom });
		}
		setPending(false);
	}, [pending, viewportInitialized, view, fitView, setViewport]);

	return { minZoom: view?.minZoom ?? 0.5, requestFit };
}
