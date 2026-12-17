import { beforeEach, describe, expect, it, vi } from "vitest";
import prisma from "@/lib/prisma";
import type { TreeNode } from "@/lib/schemas/case-export";
import { fetchElementComments } from "@/lib/services/comment-service";
import { mockNoAuth } from "../utils/auth-helpers";
import {
	applyOrThrow,
	claimAt,
	content,
	editAsJson,
	exported,
	nodeOf,
	removeNode,
	twoClaimCase,
} from "../utils/json-undo-kit";
import {
	acceptWithNode,
	evidenceIn,
	linksTo,
	liveIds,
	nodeWorld,
	pointerOf,
	postNode,
	readView,
} from "../utils/live-node-kit";
import {
	createTestCase,
	createTestComment,
	createTestElement,
} from "../utils/prisma-factories";

/**
 * A JSON-editor edit undone, redone and undone again: after each undo the
 * case reads back as it did before the edit.
 */

vi.mock("@/lib/auth/validate-session", () => ({
	validateSession: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/services/sse-connection-manager", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("@/lib/services/sse-connection-manager")
	>()),
	emitSSEEvent: vi.fn(),
}));

beforeEach(async () => {
	await mockNoAuth();
});

/** A case, who edits it, and the edit made in the JSON editor. */
interface Scenario {
	caseId: string;
	edit: (tree: TreeNode) => void;
	ownerId: string;
}

async function sharedEvidence(): Promise<Scenario> {
	const world = await twoClaimCase();
	const evidence = await createTestElement(world.kase.id, world.owner.id, {
		elementType: "EVIDENCE",
		name: "E1",
		description: "Evidence both claims cite",
	});
	await prisma.evidenceLink.createMany({
		data: [
			{ evidenceId: evidence.id, claimId: world.first.id },
			{ evidenceId: evidence.id, claimId: world.second.id },
		],
	});
	return {
		caseId: world.kase.id,
		ownerId: world.owner.id,
		edit: (tree) => removeNode(tree, evidence.id),
	};
}

async function counterGoalWithDeletedTarget(): Promise<Scenario> {
	const world = await twoClaimCase();
	await createTestElement(world.kase.id, world.owner.id, {
		elementType: "GOAL",
		name: "G2",
		description: "The second claim does not hold",
		parentId: world.first.id,
		isDefeater: true,
		defeatsElementId: world.second.id,
	});
	return {
		caseId: world.kase.id,
		ownerId: world.owner.id,
		edit: (tree) => removeNode(tree, world.second.id),
	};
}

async function moduleElement(): Promise<Scenario> {
	const world = await twoClaimCase();
	const referenced = await createTestCase(world.owner.id);
	const module = await createTestElement(world.kase.id, world.owner.id, {
		elementType: "MODULE",
		name: "M1",
		description: "A referenced argument",
		parentId: world.goal.id,
		moduleReferenceId: referenced.id,
		moduleEmbedType: "REFERENCE",
	});
	return {
		caseId: world.kase.id,
		ownerId: world.owner.id,
		edit: (tree) => removeNode(tree, module.id),
	};
}

async function placeholderInPattern(): Promise<Scenario> {
	const world = await twoClaimCase();
	await prisma.assuranceCase.update({
		where: { id: world.kase.id },
		data: { kind: "PATTERN" },
	});
	const claim = await claimAt(world.underGoal, "P3", "{hazard} is controlled");
	const placeholder = await prisma.assuranceElement.update({
		where: { id: claim.id },
		data: { isPlaceholder: true, placeholderHint: "Name the hazard" },
	});
	return {
		caseId: world.kase.id,
		ownerId: world.owner.id,
		edit: (tree) => removeNode(tree, placeholder.id),
	};
}

/** Takes a node from wherever it sits and puts it beneath another. */
function moveNode(tree: TreeNode, id: string, parentId: string): void {
	const node = nodeOf(tree, id);
	removeNode(tree, id);
	nodeOf(tree, parentId).children.push(node);
}

async function subtreeWithChildMovedOut(): Promise<Scenario> {
	const world = await twoClaimCase();
	const strategy = await createTestElement(world.kase.id, world.owner.id, {
		elementType: "STRATEGY",
		name: "S1",
		description: "Text of S1",
		parentId: world.goal.id,
	});
	const top = await claimAt(
		{ ...world.underGoal, parentId: strategy.id },
		"P3"
	);
	const beneath = { ...world.underGoal, level: 2, parentId: top.id };
	await claimAt(beneath, "P4");
	const leaving = await claimAt(beneath, "P5");
	return {
		caseId: world.kase.id,
		ownerId: world.owner.id,
		edit: (tree) => {
			moveNode(tree, leaving.id, world.second.id);
			removeNode(tree, strategy.id);
		},
	};
}

const SCENARIOS: [string, () => Promise<Scenario>][] = [
	["evidence shared by two claims", sharedEvidence],
	["the target of a counter-goal", counterGoalWithDeletedTarget],
	["a module", moduleElement],
	["a placeholder in a pattern", placeholderInPattern],
	["a nested subtree with one child moved out", subtreeWithChildMovedOut],
];

describe("delete, undo, redo, undo", () => {
	it.each(
		SCENARIOS
	)("of %s reads back as the original after each undo and as the edit after the redo", async (_label, build) => {
		const { caseId, edit, ownerId } = await build();
		const { after, before, step } = await editAsJson(ownerId, caseId, edit);
		const readBack = async () => content(await exported(ownerId, caseId));

		await applyOrThrow(ownerId, caseId, step.undo);
		expect(await readBack()).toEqual(content(before));
		await applyOrThrow(ownerId, caseId, step.redo);
		expect(await readBack()).toEqual(content(after));
		await applyOrThrow(ownerId, caseId, step.undo);
		expect(await readBack()).toEqual(content(before));
	});
});

describe("comments on an element deleted in the JSON editor", () => {
	it("are neither shown nor exported while it is deleted, and are there again after Undo", async () => {
		const world = await twoClaimCase();
		await createTestComment(world.owner.id, {
			elementId: world.first.id,
			content: "Kept with the claim",
		});
		const { step } = await editAsJson(world.owner.id, world.kase.id, (tree) =>
			removeNode(tree, world.first.id)
		);

		expect(
			await fetchElementComments(world.first.id, world.owner.id)
		).toHaveProperty("error");
		const whileDeleted = await exported(world.owner.id, world.kase.id);
		expect(JSON.stringify(whileDeleted)).not.toContain("Kept with the claim");

		await applyOrThrow(world.owner.id, world.kase.id, step.undo);
		const shown = await fetchElementComments(world.first.id, world.owner.id);
		expect(shown).toMatchObject({
			data: [{ content: "Kept with the claim" }],
		});
		const restored = await exported(world.owner.id, world.kase.id);
		expect(nodeOf(restored.tree, world.first.id).comments).toMatchObject([
			{ content: "Kept with the claim" },
		]);
	});
});

describe("Undo of a deleted evidence node after the claim was given a new one", () => {
	it("keeps the newer node as the claim's one live node", async () => {
		const world = await nodeWorld();
		await acceptWithNode(world);
		const [first] = await evidenceIn(world.kase.id);
		if (!first) {
			throw new Error("no node was made");
		}
		const { step } = await editAsJson(world.owner.id, world.kase.id, (tree) =>
			removeNode(tree, first.id)
		);
		expect((await postNode(world.claim.id)).status).toBe(200);
		const newer = await pointerOf(world.claim.id);

		await applyOrThrow(world.owner.id, world.kase.id, step.undo);

		expect(newer).not.toBe(first.id);
		expect(await pointerOf(world.claim.id)).toBe(newer);
		expect(await liveIds(world.kase.id)).toEqual([newer]);
		expect((await readView(world.claim.id)).body.evidence_node).toMatchObject({
			id: newer,
			state: "live",
		});
		const linked = (await linksTo(world.claim.id)).map((l) => l.evidenceId);
		expect(linked).toEqual(expect.arrayContaining([first.id, newer]));
	});
});
