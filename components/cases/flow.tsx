"use client";

import {
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import ReactFlow, {
	Background,
	Controls,
	useUpdateNodeInternals,
} from "reactflow";

import "reactflow/dist/style.css";
import { Loader2, Unplug, X } from "lucide-react";
import ChallengesEdge from "@/components/cases/challenges-edge";
import { nodeTypes } from "@/components/cases/node-type-resolver";
import SupportEdge from "@/components/cases/support-edge";
import { useAutoScreenshot } from "@/hooks/use-auto-screenshot";
import { CaseFitContext, useCaseViewport } from "@/hooks/use-case-viewport";
import { useKeyboardShortcuts } from "@/hooks/use-keyboard-shortcuts";
import { caseAccessAtLeast } from "@/lib/case/case-access";
import { caseFingerprint } from "@/lib/case/case-fingerprint";
import { convertAssuranceCase } from "@/lib/case/convert-case";
import { getHighlightedEdges } from "@/lib/case/edge-highlight";
import { keepLiveSelection } from "@/lib/case/keep-live-selection";
import { getLayoutedElements } from "@/lib/case/layout-helper";
import { stopSpaceScrollOnDiagramItem } from "@/lib/case/stop-space-scroll";
import { logger } from "@/lib/logger";
import { toast } from "@/lib/toast";
import useStore from "@/store/store";
import { Button } from "../ui/button";
import ActionButtons from "./action-buttons";
import CommentsSheet from "./comments-sheet";
import { PatternBanner } from "./pattern-banner";

// nodeTypes (components/cases/node-type-resolver.ts, ADR 0005 D5) and
// edgeTypes are defined at module level to ensure stable references — this
// prevents React Flow warning about recreated type-map objects.
const edgeTypes = {
	challenges: ChallengesEdge,
	support: SupportEdge,
};

interface FlowProps {
	/** Shown in the overlay stack under the header, below the other banners. */
	liveUpdatesNotice?: ReactNode;
}

function Flow({ liveUpdatesNotice }: FlowProps) {
	const updateNodeInternals = useUpdateNodeInternals();
	const {
		nodes,
		edges,
		onNodesChange,
		setNodes,
		setEdges,
		layoutNodes,
		assuranceCase,
		orphanedElements,
		layoutDirection,
		setLayoutDirection,
	} = useStore();

	const { minZoom, requestFit } = useCaseViewport(nodes, layoutDirection);
	const [loading, setLoading] = useState(true);
	const [showOrphanMessage, setShowOrphanMessage] = useState<boolean>(true);

	// Keyboard shortcuts for undo/redo
	useKeyboardShortcuts();

	// Determine if user can edit (for auto-screenshot)
	const canEdit = caseAccessAtLeast(assuranceCase?.permissions, "edit");

	// Auto-screenshot hook - captures screenshots when changes are made
	const { markChanged } = useAutoScreenshot({
		caseId: assuranceCase?.id ?? "",
		canEdit,
		selector: "#ReactFlow",
		debounceMs: 5000,
	});

	const onLayout = async (
		direction: "LR" | "TB" | "RL" | "BT" = layoutDirection
	) => {
		// getLayoutedElements itself never rejects (it falls back to the
		// pre-layout positions on an ELK failure), but this catch is a second
		// line of defence: on any other failure, leave the canvas exactly as
		// it was rather than half-applying a broken result.
		try {
			const layouted = await getLayoutedElements(nodes, edges, { direction });

			setNodes(keepLiveSelection(layouted.nodes, useStore.getState().nodes));
			setEdges(layouted.edges);

			requestFit();
		} catch (error) {
			logger.error("onLayout failed; canvas positions unchanged", { error });
			toast({
				variant: "destructive",
				title: "Layout error",
				description: "Could not re-run the layout. Positions are unchanged.",
			});
		}
	};

	// Sync layout direction from persisted case data (only on case load, not on user toggle)
	const syncedCaseIdRef = useRef<string | null>(null);
	useEffect(() => {
		if (
			assuranceCase?.id &&
			assuranceCase.layoutDirection &&
			syncedCaseIdRef.current !== assuranceCase.id
		) {
			syncedCaseIdRef.current = assuranceCase.id;
			setLayoutDirection(assuranceCase.layoutDirection);
		}
	}, [assuranceCase?.id, assuranceCase?.layoutDirection, setLayoutDirection]);

	// When layout direction changes, tell ReactFlow to re-read handle positions
	// so edge paths recalculate to connect at the correct sides of nodes
	const prevDirectionRef = useRef(layoutDirection);
	useEffect(() => {
		if (prevDirectionRef.current !== layoutDirection) {
			prevDirectionRef.current = layoutDirection;
			for (const node of nodes) {
				updateNodeInternals(node.id);
			}
		}
	}, [layoutDirection, nodes, updateNodeInternals]);

	const convert = useCallback(async () => {
		try {
			if (assuranceCase) {
				const result = await convertAssuranceCase({
					...assuranceCase,
					goals: assuranceCase.goals || [],
				});
				const { caseNodes, caseEdges } = result;

				// Send new nodes & edges to layout function
				await layoutNodes(caseNodes, caseEdges);
				setLoading(false);
			} else {
				setLoading(false);
			}
		} catch (_error) {
			toast({
				variant: "destructive",
				title: "Diagram error",
				description: "Failed to render diagram",
			});
			setLoading(false);
		}
	}, [assuranceCase, layoutNodes]);

	// intial conversion of the assurance case on component render
	useEffect(() => {
		convert();
	}, [convert]);

	// Track case changes to trigger screenshot capture
	// Only runs after loading completes so the ReactFlow element exists
	const initialLoadRef = useRef(true);
	const previousCaseRef = useRef<string | null>(null);
	useEffect(() => {
		// Wait until loading is complete - the ReactFlow element only exists when not loading
		if (loading || !assuranceCase) {
			return;
		}

		// Fingerprint the case's content, so a capture is scheduled only when
		// what the canvas shows has changed.
		const fingerprint = caseFingerprint(assuranceCase, layoutDirection);

		if (initialLoadRef.current) {
			// Opening a case records its state without capturing a thumbnail;
			// only a later change schedules one.
			previousCaseRef.current = fingerprint;
			initialLoadRef.current = false;
			return;
		}

		// Check if case content has actually changed
		if (previousCaseRef.current !== fingerprint) {
			previousCaseRef.current = fingerprint;
			markChanged();
		}
	}, [assuranceCase, layoutDirection, loading, markChanged]);

	const notifyError = (message: string) => {
		toast({
			variant: "destructive",
			title: "Uh oh! Something went wrong.",
			description: message,
		});
	};

	const reactFlowWrapper = useRef(null);

	// Selected-node edge highlight (issue: highlight a selected node's
	// edges so overlapping connectors on a cell's shared rail — ADR 0005
	// D8 — can be traced). Purely a display-layer derivation: `edges` in
	// the store is never touched, so layout (ELK, expensive) never re-runs
	// on selection, and deselecting naturally reverts to the plain array.
	const displayEdges = useMemo(
		() => getHighlightedEdges(edges, nodes),
		[edges, nodes]
	);

	return (
		<div className="min-h-screen">
			{loading ? (
				<div className="flex min-h-screen items-center justify-center">
					<Loader2 className="h-8 w-8 animate-spin" />
				</div>
			) : (
				<div data-tour="canvas" id="ChartFlow" ref={reactFlowWrapper}>
					<CaseFitContext value={requestFit}>
						<ReactFlow
							className="min-h-screen"
							edges={displayEdges}
							edgeTypes={edgeTypes}
							id="ReactFlow"
							minZoom={minZoom}
							nodes={nodes}
							nodesConnectable={false}
							nodesDraggable={false}
							nodeTypes={nodeTypes}
							onKeyDown={stopSpaceScrollOnDiagramItem}
							onNodesChange={onNodesChange}
							panActivationKeyCode={null}
						>
							<Controls className="z-50" />
							<Background />
						</ReactFlow>
						<ActionButtons actions={{ onLayout }} notifyError={notifyError} />
					</CaseFitContext>
					{/* Comments Sheet - controlled by store state */}
					<CommentsSheet />
					<div className="pointer-events-none absolute top-16 left-0 w-full">
						<PatternBanner />
						{orphanedElements &&
							orphanedElements.length > 0 &&
							showOrphanMessage && (
								<div className="pointer-events-auto w-full bg-card px-8 py-2 text-foreground shadow-sm">
									<div className="flex items-center justify-center">
										<div className="container mx-auto flex items-center justify-center gap-2">
											<Unplug className="h-4 w-4" />
											<p>You have orphaned elements for this assurance case.</p>
										</div>
										<Button
											className="hover:bg-muted"
											onClick={() => setShowOrphanMessage(false)}
											size={"icon"}
											title="Dismiss"
											variant={"ghost"}
										>
											<X className="h-4 w-4" />
										</Button>
									</div>
								</div>
							)}
						{liveUpdatesNotice}
					</div>
				</div>
			)}
		</div>
	);
}

export default Flow;
