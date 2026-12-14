"use client";

import type { ComponentType, KeyboardEvent } from "react";
import type { NodeProps } from "reactflow";

/**
 * Stops an Escape pressed in one of a node's portaled overlays (its edit
 * dialog, menus, confirmations, popovers) from reaching React Flow's node key
 * handler through the React tree, which would select the node. The overlay
 * still closes: Radix listens for Escape on the document in the capture phase.
 * Stopping the event here also stops it at the document, where Next attaches
 * React's listeners, so window listeners such as the tour's Escape-to-skip do
 * not receive an Escape from a node's overlay. That is intended: one Escape
 * closes one layer.
 */
function stopOverlayEscape(event: KeyboardEvent<HTMLDivElement>) {
	if (
		event.key === "Escape" &&
		event.target instanceof Node &&
		!event.currentTarget.contains(event.target)
	) {
		event.stopPropagation();
	}
}

/**
 * Wraps a node component so every overlay it renders, wherever it sits in the
 * component, is covered. The wrapper adds no box of its own.
 */
export function withOverlayEscapeGuard(
	NodeComponent: ComponentType<NodeProps>
): ComponentType<NodeProps> {
	function Guarded(props: NodeProps) {
		return (
			// biome-ignore lint/a11y/noStaticElementInteractions: the wrapper only filters key events that bubble up from its children; it takes no input itself
			// biome-ignore lint/a11y/noNoninteractiveElementInteractions: same wrapper, same reason
			<div onKeyDown={stopOverlayEscape} style={{ display: "contents" }}>
				<NodeComponent {...props} />
			</div>
		);
	}
	Guarded.displayName = `WithOverlayEscapeGuard(${
		NodeComponent.displayName || NodeComponent.name || "Node"
	})`;
	return Guarded;
}
