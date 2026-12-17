/**
 * History of a JSON editor edit.
 *
 * An edit is recorded as one batch command that holds the changes which undo
 * it and the changes which redo it. Both lists come from comparing the case as
 * it was before the edit with the case as the server holds it afterwards, so
 * what the server did by itself (a placeholder marker taken off, a name given
 * to a new element) is in them. Only the elements and evidence links the edit
 * touched are kept, so a change somebody else made in between is not undone.
 */

import {
	computeTreeDiff,
	type ElementChange,
	type UpdateElementData,
} from "@/lib/case/tree-diff";
import type { CaseExportNested, TreeNode } from "@/lib/schemas/case-export";
import type { HistoryEntry } from "@/types/history";

/** The key an evidence link is known by. */
function linkKey(link: { claimId: string; evidenceId: string }): string {
	return `${link.evidenceId}:${link.claimId}`;
}

/** Every element of a tree, parents before children. */
function elementsOf(node: TreeNode, into: TreeNode[] = []): TreeNode[] {
	into.push(node);
	for (const child of node.children) {
		elementsOf(child, into);
	}
	return into;
}

/** What an edit touched: the elements it changed and the evidence links it moved. */
interface Touched {
	elementIds: Set<string>;
	linkKeys: Set<string>;
}

/**
 * The elements and links the applied changes touch, plus the challenges that
 * name an element the edit deleted: the server clears their target, and undo
 * must set it again.
 */
function touchedBy(
	applied: ElementChange[],
	before: CaseExportNested
): Touched {
	const elementIds = new Set<string>();
	const linkKeys = new Set<string>();
	const deletedIds = new Set<string>();
	for (const change of applied) {
		if (change.type === "link_evidence" || change.type === "unlink_evidence") {
			linkKeys.add(linkKey(change));
			continue;
		}
		elementIds.add(change.elementId);
		if (change.type === "delete") {
			deletedIds.add(change.elementId);
		}
	}
	for (const node of elementsOf(before.tree)) {
		if (node.defeatsElementId && deletedIds.has(node.defeatsElementId)) {
			elementIds.add(node.id);
		}
	}
	return { elementIds, linkKeys };
}

/**
 * The changes of a comparison that concern what the edit touched. An update
 * leaves out the level, which the server works out from where an element
 * sits, and is dropped when nothing else is left in it.
 */
function keepTouched(
	changes: ElementChange[],
	touched: Touched
): ElementChange[] {
	const kept: ElementChange[] = [];
	for (const change of changes) {
		if (change.type === "link_evidence" || change.type === "unlink_evidence") {
			if (touched.linkKeys.has(linkKey(change))) {
				kept.push(change);
			}
		} else if (touched.elementIds.has(change.elementId)) {
			kept.push(change);
		}
	}
	return kept.flatMap((change): ElementChange[] => {
		if (change.type !== "update") {
			return [change];
		}
		const { level: _level, ...data }: UpdateElementData = change.data;
		return Object.keys(data).length > 0 ? [{ ...change, data }] : [];
	});
}

/** What the batch command of a JSON editor edit holds. */
export interface JsonEditHistoryInput {
	/** The case as the server holds it after the edit. */
	after: CaseExportNested;
	/** The changes the edit sent to the server. */
	applied: ElementChange[];
	/** The case as it was before the edit. */
	before: CaseExportNested;
	caseId: string;
	description: string;
}

/**
 * The history entry for a JSON editor edit, or null when the edit left nothing
 * to undo.
 */
export function buildJsonEditHistory(
	input: JsonEditHistoryInput
): HistoryEntry | null {
	const touched = touchedBy(input.applied, input.before);
	const undo = keepTouched(
		computeTreeDiff(input.after, input.before).changes,
		touched
	);
	const redo = keepTouched(
		computeTreeDiff(input.before, input.after).changes,
		touched
	);
	if (undo.length === 0) {
		return null;
	}
	return {
		id: crypto.randomUUID(),
		timestamp: Date.now(),
		description: input.description,
		commands: [
			{
				type: "batch",
				elementId: input.caseId,
				elementType: "case",
				before: null,
				after: null,
				batch: { caseId: input.caseId, undo, redo },
			},
		],
	};
}
