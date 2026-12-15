"use client";

import { Eye, EyeOff } from "lucide-react";
import { useEffect, useState } from "react";
import type { Node } from "reactflow";

import ActionTooltip from "@/components/ui/action-tooltip";
import { useLayoutView } from "@/hooks/use-case-viewport";
import { toggleHiddenForChildren } from "@/lib/case";
import useStore from "@/store/store";

const TOGGLE_LABEL = "Show/Hide children";

interface ToggleButtonProps {
	node: Node;
}

const ToggleButton = ({ node }: ToggleButtonProps) => {
	const [hidden, setHidden] = useState<boolean>(false);
	const nodes = useStore((state) => state.nodes);
	const edges = useStore((state) => state.edges);
	const layoutNodes = useStore((state) => state.layoutNodes);
	const assuranceCase = useStore((state) => state.assuranceCase);
	const setAssuranceCase = useStore((state) => state.setAssuranceCase);
	const { requestFit, getNodes, getEdges } = useLayoutView();

	useEffect(() => {
		const currentNode = nodes.find((n) => n.id === node.id);
		if (currentNode) {
			const { property_claims, strategies } = currentNode.data;

			if (property_claims && property_claims.length > 0) {
				setHidden(property_claims[0].hidden);
			}

			if (strategies && strategies.length > 0) {
				setHidden(strategies[0].hidden);
			}
		}
	}, [node.id, nodes]);

	const handleToggle = (e: React.MouseEvent) => {
		e.stopPropagation();

		const hasChildren = edges.some((edge) => edge.source === node.id);
		if (!hasChildren) {
			return;
		}

		setHidden(!hidden);

		const currentNode = nodes.find((n) => n.id === node.id);
		if (currentNode && assuranceCase) {
			// Toggle hidden property for the children of the element with currentNode.data.id
			const updatedAssuranceCase = toggleHiddenForChildren(
				assuranceCase,
				currentNode.data.id
			);
			setAssuranceCase(updatedAssuranceCase);

			// Wait for DOM to update, then re-layout with fresh nodes/edges and fit view
			// Use 500ms to ensure React Flow measures the new sizes.
			setTimeout(() => {
				window.requestAnimationFrame(() => {
					window.requestAnimationFrame(() => {
						window.requestAnimationFrame(() => {
							const currentNodes = getNodes();
							const currentEdges = getEdges();
							layoutNodes(currentNodes, currentEdges).then(() => requestFit());
						});
					});
				});
			}, 500);
		}
	};

	const hasChildren = edges.some((edge) => edge.source === node.id);
	if (!hasChildren) {
		return null;
	}

	return (
		<ActionTooltip label={TOGGLE_LABEL}>
			<button
				aria-label={TOGGLE_LABEL}
				onClick={handleToggle}
				onMouseDown={(e) => e.stopPropagation()}
				type="button"
			>
				<div className="inline-flex rounded-full p-1 hover:bg-foreground/10">
					{hidden ? <EyeOff size={16} /> : <Eye size={16} />}
				</div>
			</button>
		</ActionTooltip>
	);
};

export default ToggleButton;
