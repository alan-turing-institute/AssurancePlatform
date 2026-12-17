/**
 * Helpers for tests of JSON-editor edits and their Undo: the case read as the
 * editor reads it, an edit applied as the editor applies it, and the batch
 * history the edit records.
 */

import { buildJsonEditHistory } from "@/lib/case/json-edit-history";
import { computeTreeDiff, type ElementChange } from "@/lib/case/tree-diff";
import prisma from "@/lib/prisma";
import type { CaseExportNested, TreeNode } from "@/lib/schemas/case-export";
import { applyBatchUpdate } from "@/lib/services/case-batch-update-service";
import { exportCase } from "@/lib/services/case-export-service";
import {
	createTestCase,
	createTestElement,
	createTestUser,
} from "./prisma-factories";

/** The case as the JSON editor reads it, with comments. */
export async function exported(
	userId: string,
	caseId: string
): Promise<CaseExportNested> {
	const result = await exportCase(userId, caseId, { includeComments: true });
	if ("error" in result) {
		throw new Error(`export failed: ${result.error}`);
	}
	return result.data;
}

/** A document without the time it was read, so two reads can be compared. */
export function content(document: CaseExportNested) {
	const { exportedAt: _readAt, ...rest } = document;
	return rest;
}

/** Applies changes through the batch service and fails the test on a refusal. */
export async function applyOrThrow(
	userId: string,
	caseId: string,
	changes: ElementChange[]
): Promise<void> {
	const result = await applyBatchUpdate(userId, caseId, changes);
	if ("error" in result) {
		throw new Error(`batch refused: ${result.error}`);
	}
}

/** The two lists of a recorded JSON-editor step. */
export interface RecordedStep {
	redo: ElementChange[];
	undo: ElementChange[];
}

/**
 * Edits the document as a person does in the JSON editor, applies the
 * difference, reads the case back and returns the step the edit records.
 */
export async function editAsJson(
	userId: string,
	caseId: string,
	edit: (tree: TreeNode) => void
): Promise<{
	after: CaseExportNested;
	before: CaseExportNested;
	step: RecordedStep;
}> {
	const before = await exported(userId, caseId);
	const edited = structuredClone(before);
	edit(edited.tree);
	const applied = computeTreeDiff(before, edited).changes;
	await applyOrThrow(userId, caseId, applied);
	const after = await exported(userId, caseId);
	const entry = buildJsonEditHistory({
		applied,
		before,
		after,
		caseId,
		description: "JSON editor edit",
	});
	const batch = entry?.commands[0]?.batch;
	if (!batch) {
		throw new Error("the edit recorded no step");
	}
	return { after, before, step: { undo: batch.undo, redo: batch.redo } };
}

/** Every node of a tree, parents first. */
function nodesOf(node: TreeNode, into: TreeNode[] = []): TreeNode[] {
	into.push(node);
	for (const child of node.children) {
		nodesOf(child, into);
	}
	return into;
}

/** The first node of the tree with this id. */
export function nodeOf(tree: TreeNode, id: string): TreeNode {
	const found = nodesOf(tree).find((node) => node.id === id);
	if (!found) {
		throw new Error(`no node ${id} in the document`);
	}
	return found;
}

/** Takes every copy of the element with this id out of the tree. */
export function removeNode(tree: TreeNode, id: string): void {
	for (const node of nodesOf(tree)) {
		node.children = node.children.filter((child) => child.id !== id);
	}
}

/**
 * A property claim stored with the level the server gives a claim at that
 * depth, as every claim made through the app has.
 */
export async function claimAt(
	place: { caseId: string; level: number; ownerId: string; parentId: string },
	name: string,
	description = `Text of ${name}`
) {
	const row = await createTestElement(place.caseId, place.ownerId, {
		elementType: "PROPERTY_CLAIM",
		name,
		description,
		parentId: place.parentId,
	});
	return await prisma.assuranceElement.update({
		where: { id: row.id },
		data: { level: place.level },
	});
}

/** A case with a top goal and two claims under it, owned by a new user. */
export async function twoClaimCase() {
	const owner = await createTestUser();
	const kase = await createTestCase(owner.id);
	const goal = await createTestElement(kase.id, owner.id, {
		elementType: "GOAL",
		name: "G1",
		description: "The top goal",
		role: "TOP_LEVEL",
	});
	const underGoal = {
		caseId: kase.id,
		level: 1,
		ownerId: owner.id,
		parentId: goal.id,
	};
	const first = await claimAt(underGoal, "P1", "First claim");
	const second = await claimAt(underGoal, "P2", "Second claim");
	return { owner, kase, goal, first, second, underGoal };
}

/** The create a JSON-editor undo sends to bring back a claim as stored. */
export function claimCreate(
	row: { description: string; id: string; name: string | null },
	parentId: string,
	type = "PROPERTY_CLAIM"
): ElementChange {
	return {
		type: "create",
		elementId: row.id,
		parentId,
		data: {
			id: row.id,
			type,
			name: row.name,
			description: row.description,
			inSandbox: false,
		},
	};
}
