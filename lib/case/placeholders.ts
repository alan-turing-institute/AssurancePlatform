/**
 * Placeholders and pattern markers: the rules that decide when an element is
 * still "to fill in", and what an edit does to the markers an element carries.
 * Pure, so the services that write elements and the screens that record
 * history apply the same rules.
 */

import { contextEqual } from "@/lib/case/context-equal";
import {
	type DefinedTerm,
	parseContextEntries,
	type TermSource,
	termsInReach,
	unsetVariablesMentioned,
} from "@/lib/case/defined-terms";
import type { CaseKind, TreeNode } from "@/lib/schemas/case-export";
import type { ContextEntry } from "@/lib/schemas/context-entry";

/** The words for the number of elements a case still has to fill in. */
export function placeholderCountMessage(count: number): string {
	return `${count} ${count === 1 ? "element" : "elements"} still to fill in`;
}

/** The words for the number of variables, mentioned in a case, that have no value. */
export function unsetVariableCountMessage(count: number): string {
	return `${count} ${count === 1 ? "variable" : "variables"} with no value`;
}

/**
 * The reason a case cannot be published, from what is left to fill in: the
 * placeholders and the mentioned variables with no value, each with its count
 * and left out when there are none. Empty when nothing is left.
 */
export function fillInCountMessage(counts: {
	placeholders: number;
	unsetVariables: number;
}): string {
	return [
		counts.placeholders > 0 ? placeholderCountMessage(counts.placeholders) : "",
		counts.unsetVariables > 0
			? unsetVariableCountMessage(counts.unsetVariables)
			: "",
	]
		.filter(Boolean)
		.join("; ");
}

/**
 * How many variables with no value the text of an exported tree mentions. A
 * variable counts once however often it is mentioned, and a mention counts
 * only where the variable is in reach of the element that makes it.
 */
export function countUnsetVariables(root: TreeNode): number {
	const unset = new Set<string>();
	const visit = (node: TreeNode, ancestors: readonly TermSource[]) => {
		const chain: TermSource[] = [
			{ id: node.id, name: node.name, context: node.context },
			...ancestors,
		];
		for (const id of unsetVariablesMentioned(node, termsInReach(chain))) {
			unset.add(id);
		}
		for (const child of node.children) {
			visit(child, chain);
		}
	};
	visit(root, []);
	return unset.size;
}

/**
 * How many elements are placeholders. An element listed more than once (a
 * piece of evidence shown under each claim that links it) counts once.
 */
export function countPlaceholders(
	items: Iterable<{ id: string; isPlaceholder?: boolean | null }>
): number {
	const placeholderIds = new Set<string>();
	for (const item of items) {
		if (item.isPlaceholder) {
			placeholderIds.add(item.id);
		}
	}
	return placeholderIds.size;
}

/** What a card on the diagram carries of its element's text, and the terms in its reach. */
interface CardData {
	assumption?: unknown;
	context?: unknown;
	description?: unknown;
	justification?: unknown;
	termsInReach?: unknown;
}

function textOrUndefined(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

/**
 * `countUnsetVariables` for the cards of the open diagram, which each carry
 * the terms in their reach.
 */
export function countUnsetVariablesOnCards(
	cards: Iterable<CardData | undefined>
): number {
	const unset = new Set<string>();
	for (const card of cards) {
		if (!card) {
			continue;
		}
		const terms = Array.isArray(card.termsInReach)
			? (card.termsInReach as DefinedTerm[])
			: [];
		const mentioned = unsetVariablesMentioned(
			{
				description: textOrUndefined(card.description),
				assumption: textOrUndefined(card.assumption),
				justification: textOrUndefined(card.justification),
				context: parseContextEntries(card.context),
			},
			terms
		);
		for (const id of mentioned) {
			unset.add(id);
		}
	}
	return unset.size;
}

/** Every node of an exported tree. */
export function treeNodes(root: TreeNode): TreeNode[] {
	const nodes: TreeNode[] = [];
	const pending = [root];
	for (let node = pending.pop(); node; node = pending.pop()) {
		nodes.push(node);
		pending.push(...node.children);
	}
	return nodes;
}

/**
 * Whether writing `written` as an element's description takes the
 * "to fill in" marker off it. It does in a case, for text that is not empty
 * and differs from what is stored; in a pattern, nothing clears: the author
 * decides whether the person using the pattern writes the element.
 */
export function writingClearsPlaceholder(
	kind: CaseKind | undefined,
	stored: string,
	written: string | undefined
): boolean {
	return (
		kind === "CASE" &&
		written !== undefined &&
		written.trim() !== "" &&
		written !== stored
	);
}

/**
 * The element data a history entry records for an edit made from the
 * browser, before and after. The server takes the marker off a placeholder
 * when its description is written in a case, so the after state says so:
 * redoing the edit then sends the marker off, not the one it started with.
 * An edit that sets the marker itself (in a pattern) records the state before
 * with the marker spelled out, so undoing it can switch the marker back off.
 * An edit that writes a status records the state before with the status
 * spelled out too: an element that never had one carries none, and a request
 * with no status leaves the new one in place, so undoing records it as `null`.
 */
export function recordedStates(
	kind: CaseKind | undefined,
	before: Record<string, unknown>,
	fields: Record<string, unknown>
): { after: Record<string, unknown>; before: Record<string, unknown> } {
	const after = { ...before, ...fields };
	const written =
		typeof fields.description === "string" ? fields.description : undefined;
	if (
		writingClearsPlaceholder(kind, String(before.description ?? ""), written)
	) {
		after.isPlaceholder = false;
	}
	const statusSpelledOut =
		fields.assertionStatus === undefined
			? before
			: { ...before, assertionStatus: before.assertionStatus ?? null };
	if (fields.isPlaceholder === undefined) {
		return { before: statusSpelledOut, after };
	}
	return {
		before: {
			...statusSpelledOut,
			isPlaceholder: before.isPlaceholder === true,
			placeholderHint: before.placeholderHint ?? null,
		},
		after,
	};
}

/** The text of an element, as it is stored or as an edit writes it. */
export interface ElementText {
	assumption?: string | null;
	context?: ContextEntry[];
	description?: string;
	justification?: string | null;
}

/** What an element already holds, with whether it came from a pattern. */
export interface StoredElementText extends ElementText {
	description: string;
	fromPattern: boolean;
}

/** An element row as stored, read as the text the pattern-marker rules compare with. */
export function storedElementText(row: {
	assumption: string | null;
	context: unknown;
	description: string;
	fromPattern: boolean;
	justification: string | null;
}): StoredElementText {
	return {
		description: row.description,
		assumption: row.assumption,
		justification: row.justification,
		context: parseContextEntries(row.context),
		fromPattern: row.fromPattern,
	};
}

function differs(
	written: string | null | undefined,
	stored: string | null | undefined
): boolean {
	return written !== undefined && (written ?? "") !== (stored ?? "");
}

/**
 * Whether an edit writes text that differs from the stored text. Only the
 * fields the edit carries are compared: the edit dialog sends the assumption,
 * justification and context every time, so what counts is a difference from
 * the stored value, not the presence of the field.
 */
function changesText(stored: ElementText, edit: ElementText): boolean {
	return (
		differs(edit.description, stored.description) ||
		differs(edit.assumption, stored.assumption) ||
		differs(edit.justification, stored.justification) ||
		(edit.context !== undefined && !contextEqual(edit.context, stored.context))
	);
}

/** The pattern markers an edit changes by itself. */
export interface PatternMarkerChanges {
	isPlaceholder?: false;
	modifiedFromPattern?: true;
}

/**
 * The markers a text edit changes on an element of a case of this kind:
 * writing the description takes the placeholder marker off (unless the edit
 * sets the marker itself), and changing text on an element that came from a
 * pattern marks it as modified.
 */
export function patternMarkersForEdit(input: {
	edit: ElementText;
	kind: CaseKind;
	placeholderSetByEdit: boolean;
	stored: StoredElementText;
}): PatternMarkerChanges {
	const { edit, kind, placeholderSetByEdit, stored } = input;
	const changes: PatternMarkerChanges = {};
	if (
		!placeholderSetByEdit &&
		writingClearsPlaceholder(kind, stored.description, edit.description)
	) {
		changes.isPlaceholder = false;
	}
	if (stored.fromPattern && changesText(stored, edit)) {
		changes.modifiedFromPattern = true;
	}
	return changes;
}
