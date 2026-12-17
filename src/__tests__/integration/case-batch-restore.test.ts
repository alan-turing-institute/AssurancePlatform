import { describe, expect, it, vi } from "vitest";
import type { ElementChange } from "@/lib/case/tree-diff";
import prisma from "@/lib/prisma";
import { ONE_GOAL_PER_CASE } from "@/lib/services/element-service";
import { expectError, expectSuccess } from "../utils/assertion-helpers";
import {
	createTestCase,
	createTestComment,
	createTestElement,
	createTestUser,
} from "../utils/prisma-factories";

vi.mock("@/lib/services/sse-connection-manager", () => ({
	emitSSEEvent: vi.fn(),
	sseConnectionManager: { broadcast: vi.fn() },
}));

const NOT_FOUND_PATTERN = /not found in this case|non-existent parent/;

async function apply(userId: string, caseId: string, changes: ElementChange[]) {
	const { applyBatchUpdate } = await import(
		"@/lib/services/case-batch-update-service"
	);
	return applyBatchUpdate(userId, caseId, changes);
}

/** A goal with two claims under it, one holding a sub-claim, and evidence both claims share. */
async function sharedEvidenceCase() {
	const user = await createTestUser();
	const testCase = await createTestCase(user.id);
	const goal = await createTestElement(testCase.id, user.id, {
		elementType: "GOAL",
		name: "G1",
		role: "TOP_LEVEL",
	});
	const first = await createTestElement(testCase.id, user.id, {
		elementType: "PROPERTY_CLAIM",
		name: "P1",
		description: "First claim",
		parentId: goal.id,
	});
	const sub = await createTestElement(testCase.id, user.id, {
		elementType: "PROPERTY_CLAIM",
		name: "P3",
		description: "Sub claim",
		parentId: first.id,
	});
	const second = await createTestElement(testCase.id, user.id, {
		elementType: "PROPERTY_CLAIM",
		name: "P2",
		description: "Second claim",
		parentId: goal.id,
	});
	const evidence = await createTestElement(testCase.id, user.id, {
		elementType: "EVIDENCE",
		name: "E1",
		description: "Shared evidence",
	});
	await prisma.evidenceLink.createMany({
		data: [
			{ evidenceId: evidence.id, claimId: first.id },
			{ evidenceId: evidence.id, claimId: second.id },
		],
	});
	return { user, testCase, goal, first, sub, second, evidence };
}

/** The create that brings back a claim exactly as the fixture left it. */
function claimCreate(
	row: { id: string; name: string | null; description: string },
	parentId: string
): ElementChange {
	return {
		type: "create",
		elementId: row.id,
		parentId,
		data: {
			id: row.id,
			type: "PROPERTY_CLAIM",
			name: row.name,
			description: row.description,
			inSandbox: false,
		},
	};
}

function row(id: string) {
	return prisma.assuranceElement.findUniqueOrThrow({ where: { id } });
}

describe("a batch delete and the batch that undoes it", () => {
	it("keeps the rows, their comment and their health settings, and brings them back", async () => {
		const { user, testCase, first, sub, second, evidence } =
			await sharedEvidenceCase();
		const comment = await createTestComment(user.id, {
			caseId: testCase.id,
			elementId: first.id,
		});
		await prisma.pluginHealthCriteria.create({
			data: {
				claimId: first.id,
				state: "ACCEPTED",
				checkName: "check",
				settings: {},
				ruleVersion: 1,
				reductionVersion: 1,
				aggregationVersion: 1,
				source: {},
				checkDescription: {},
				revision: 1,
				updatedById: user.id,
				updatedAt: new Date(),
			},
		});

		expectSuccess(
			await apply(user.id, testCase.id, [
				{ type: "unlink_evidence", evidenceId: evidence.id, claimId: first.id },
				{ type: "delete", elementId: first.id },
				{ type: "delete", elementId: sub.id },
			])
		);

		const marked = await row(first.id);
		expect(marked.deletedAt).not.toBeNull();
		expect(marked.deletedById).toBe(user.id);
		expect((await row(sub.id)).deletedAt).not.toBeNull();
		expect((await row(evidence.id)).deletedAt).toBeNull();
		expect((await row(second.id)).deletedAt).toBeNull();
		expect(
			await prisma.evidenceLink.count({ where: { evidenceId: evidence.id } })
		).toBe(1);

		expectSuccess(
			await apply(user.id, testCase.id, [
				claimCreate(first, first.parentId as string),
				claimCreate(sub, first.id),
				{ type: "link_evidence", evidenceId: evidence.id, claimId: first.id },
			])
		);

		expect((await row(first.id)).deletedAt).toBeNull();
		expect((await row(first.id)).deletedById).toBeNull();
		expect((await row(sub.id)).parentId).toBe(first.id);
		expect(
			await prisma.comment.count({
				where: { id: comment.id, elementId: first.id },
			})
		).toBe(1);
		expect(
			await prisma.pluginHealthCriteria.count({ where: { claimId: first.id } })
		).toBe(1);
		expect(
			await prisma.evidenceLink.count({ where: { evidenceId: evidence.id } })
		).toBe(2);
	});

	it("marks the live rows beneath a deleted element and leaves rows already in the bin as they were", async () => {
		const { user, testCase, first, sub } = await sharedEvidenceCase();
		const earlier = new Date("2026-01-01T00:00:00.000Z");
		const binned = await createTestElement(testCase.id, user.id, {
			elementType: "PROPERTY_CLAIM",
			name: "P9",
			parentId: sub.id,
		});
		await prisma.assuranceElement.update({
			where: { id: binned.id },
			data: { deletedAt: earlier, deletedById: user.id },
		});

		expectSuccess(
			await apply(user.id, testCase.id, [
				{ type: "delete", elementId: first.id },
			])
		);

		expect((await row(sub.id)).deletedAt).not.toBeNull();
		expect((await row(binned.id)).deletedAt?.toISOString()).toBe(
			earlier.toISOString()
		);
	});

	it("clears the citation of a deleted element and flags the challenge that named it", async () => {
		const { user, testCase, first, second } = await sharedEvidenceCase();
		const otherCase = await createTestCase(user.id);
		const citing = await createTestElement(otherCase.id, user.id, {
			elementType: "AWAY_GOAL",
			name: "AG1",
			moduleReferenceId: testCase.id,
			citedElementId: first.id,
		});
		const challenge = await createTestElement(testCase.id, user.id, {
			elementType: "GOAL",
			name: "CG1",
			isDefeater: true,
			parentId: second.id,
			defeatsElementId: first.id,
		});

		expectSuccess(
			await apply(user.id, testCase.id, [
				{ type: "delete", elementId: first.id },
			])
		);

		const afterDelete = await row(challenge.id);
		expect(afterDelete.defeatsElementId).toBeNull();
		expect(afterDelete.defeatsDangling).toBe(true);
		expect(await row(citing.id)).toMatchObject({
			citedElementId: null,
			citationDangling: true,
		});

		expectSuccess(
			await apply(user.id, testCase.id, [
				claimCreate(first, first.parentId as string),
				{
					type: "update",
					elementId: challenge.id,
					data: { defeatsElementId: first.id },
				},
			])
		);

		expect(await row(challenge.id)).toMatchObject({
			defeatsElementId: first.id,
			defeatsDangling: false,
		});
	});

	it("keeps an element moved out from beneath a deleted one, and puts both back", async () => {
		const { user, testCase, goal, first, sub, second } =
			await sharedEvidenceCase();

		expectSuccess(
			await apply(user.id, testCase.id, [
				{ type: "update", elementId: sub.id, data: { parentId: second.id } },
				{ type: "delete", elementId: first.id },
			])
		);
		expect((await row(first.id)).deletedAt).not.toBeNull();
		expect(await row(sub.id)).toMatchObject({
			deletedAt: null,
			parentId: second.id,
		});

		expectSuccess(
			await apply(user.id, testCase.id, [
				claimCreate(first, goal.id),
				{ type: "update", elementId: sub.id, data: { parentId: first.id } },
			])
		);
		expect((await row(first.id)).deletedAt).toBeNull();
		expect((await row(sub.id)).parentId).toBe(first.id);
	});

	it("writes an element again when one batch deletes and creates its id", async () => {
		const { user, testCase, first, goal } = await sharedEvidenceCase();
		const comment = await createTestComment(user.id, {
			caseId: testCase.id,
			elementId: first.id,
		});

		expectSuccess(
			await apply(user.id, testCase.id, [
				{ type: "delete", elementId: first.id },
				claimCreate({ ...first, description: "Rewritten" }, goal.id),
			])
		);

		expect(await row(first.id)).toMatchObject({
			deletedAt: null,
			description: "Rewritten",
		});
		expect(await prisma.comment.count({ where: { id: comment.id } })).toBe(1);
	});
});

describe("a create of an element that is in the bin", () => {
	it("writes the create's content, empties what it leaves out, and keeps what the document never holds", async () => {
		const { user, testCase, first, goal } = await sharedEvidenceCase();
		await prisma.assuranceElement.update({
			where: { id: first.id },
			data: {
				assumption: "An assumption",
				justification: "A justification",
				url: "https://example.org/a",
				urls: ["https://example.org/a", "https://example.org/b"],
				role: "SUPPORTING",
				assertionStatus: "ASSUMED",
				context: ["Some context"],
				placeholderHint: "A stale hint",
				fromPattern: true,
				modifiedFromPattern: true,
				deletedAt: new Date(),
				deletedById: user.id,
			},
		});

		expectSuccess(
			await apply(user.id, testCase.id, [claimCreate(first, goal.id)])
		);

		expect(await row(first.id)).toMatchObject({
			deletedAt: null,
			assumption: null,
			justification: null,
			assertionStatus: null,
			context: [],
			isDefeater: false,
			isPlaceholder: false,
			urls: ["https://example.org/a", "https://example.org/b"],
			placeholderHint: "A stale hint",
			fromPattern: true,
			modifiedFromPattern: true,
			createdById: first.createdById,
			createdAt: first.createdAt,
		});
	});

	it("takes the placeholder hint from the create when the element is a placeholder", async () => {
		const { user, testCase, first, goal } = await sharedEvidenceCase();
		await prisma.assuranceElement.update({
			where: { id: first.id },
			data: { deletedAt: new Date(), deletedById: user.id },
		});
		const create = claimCreate(first, goal.id);
		if (create.type !== "create") {
			throw new Error("not a create");
		}

		expectSuccess(
			await apply(user.id, testCase.id, [
				{
					...create,
					data: {
						...create.data,
						isPlaceholder: true,
						placeholderHint: "Fill in",
					},
				},
			])
		);

		expect(await row(first.id)).toMatchObject({
			isPlaceholder: true,
			placeholderHint: "Fill in",
		});
	});

	it("refuses a marked element as the target of an update, a parent, a challenge or an evidence link", async () => {
		const { user, testCase, first, second, evidence } =
			await sharedEvidenceCase();
		await prisma.assuranceElement.update({
			where: { id: first.id },
			data: { deletedAt: new Date(), deletedById: user.id },
		});
		const newId = "11111111-1111-4111-8111-111111111111";
		const child = (extra: object): ElementChange => ({
			type: "create",
			elementId: newId,
			parentId: second.id,
			data: {
				id: newId,
				type: "GOAL",
				name: "CG1",
				description: "Counter",
				inSandbox: false,
				isDefeater: true,
				...extra,
			},
		});
		const refused: ElementChange[][] = [
			[
				{
					type: "update",
					elementId: first.id,
					data: { description: "Edited" },
				},
			],
			[
				{
					type: "update",
					elementId: second.id,
					data: { parentId: first.id },
				},
			],
			[
				{
					...child({}),
					parentId: first.id,
				} as ElementChange,
			],
			[child({ defeatsElementId: first.id })],
			[
				{
					type: "update",
					elementId: second.id,
					data: { defeatsElementId: first.id },
				},
			],
			[{ type: "link_evidence", evidenceId: evidence.id, claimId: first.id }],
		];

		for (const changes of refused) {
			expectError(
				await apply(user.id, testCase.id, changes),
				NOT_FOUND_PATTERN
			);
		}
		expect((await row(first.id)).description).toBe("First claim");
		expect((await row(first.id)).deletedAt).not.toBeNull();
	});

	it("leaves everything unchanged when the batch is refused", async () => {
		const { user, testCase, first, sub, goal } = await sharedEvidenceCase();
		await prisma.assuranceElement.updateMany({
			where: { id: { in: [first.id, sub.id] } },
			data: { deletedAt: new Date(), deletedById: user.id },
		});

		expectError(
			await apply(user.id, testCase.id, [
				claimCreate(first, goal.id),
				{ type: "update", elementId: sub.id, data: { description: "x" } },
			])
		);

		expect((await row(first.id)).deletedAt).not.toBeNull();
		expect((await row(sub.id)).description).toBe("Sub claim");
	});

	it("does not write an element of another case, in the bin or not", async () => {
		const { user, testCase, goal } = await sharedEvidenceCase();
		const otherCase = await createTestCase(user.id);
		const foreign = await createTestElement(otherCase.id, user.id, {
			elementType: "PROPERTY_CLAIM",
			name: "P1",
			description: "Foreign",
		});
		const create = claimCreate(foreign, goal.id);

		for (const binned of [false, true]) {
			if (binned) {
				await prisma.assuranceElement.update({
					where: { id: foreign.id },
					data: { deletedAt: new Date(), deletedById: user.id },
				});
			}
			expectError(await apply(user.id, testCase.id, [create]));
			expect(await row(foreign.id)).toMatchObject({
				caseId: otherCase.id,
				description: "Foreign",
			});
		}
	});

	it("refuses a create whose id is a live element of the case", async () => {
		const { user, testCase, first, goal } = await sharedEvidenceCase();

		expectError(
			await apply(user.id, testCase.id, [claimCreate(first, goal.id)])
		);
	});

	it("brings back a top goal only while the case has no other", async () => {
		const user = await createTestUser();
		const testCase = await createTestCase(user.id);
		const binnedGoal = await createTestElement(testCase.id, user.id, {
			elementType: "GOAL",
			name: "G1",
			role: "TOP_LEVEL",
			description: "Old goal",
		});
		await prisma.assuranceElement.update({
			where: { id: binnedGoal.id },
			data: { deletedAt: new Date(), deletedById: user.id },
		});
		await createTestElement(testCase.id, user.id, {
			elementType: "GOAL",
			name: "G2",
			role: "TOP_LEVEL",
		});

		const result = await apply(user.id, testCase.id, [
			{
				type: "create",
				elementId: binnedGoal.id,
				parentId: null,
				data: {
					id: binnedGoal.id,
					type: "GOAL",
					name: "G1",
					description: "Old goal",
					inSandbox: false,
				},
			},
		]);

		expectError(result, ONE_GOAL_PER_CASE);
		expect((await row(binnedGoal.id)).deletedAt).not.toBeNull();
	});
});

describe("declarations on an element that is brought back", () => {
	async function binnedAwayGoal(status: "AS_CITED" | "ASSERTED") {
		const user = await createTestUser();
		const testCase = await createTestCase(user.id);
		const goal = await createTestElement(testCase.id, user.id, {
			elementType: "GOAL",
			name: "G1",
			role: "TOP_LEVEL",
		});
		const owner = await createTestUser();
		const hidden = await createTestCase(owner.id);
		const away = await createTestElement(testCase.id, user.id, {
			elementType: "AWAY_GOAL",
			name: "AG1",
			description: "Away goal",
			parentId: goal.id,
			moduleReferenceId: hidden.id,
			assertionStatus: status,
		});
		const create = (overrides: {
			assertionStatus?: "AS_CITED" | "ASSERTED";
			moduleReferenceId?: string;
		}): ElementChange => ({
			type: "create",
			elementId: away.id,
			parentId: goal.id,
			data: {
				id: away.id,
				type: "AWAY_GOAL",
				name: "AG1",
				description: "Away goal",
				inSandbox: false,
				assertionStatus: status,
				moduleReferenceId: hidden.id,
				...overrides,
			},
		});
		return { user, testCase, away, hidden, owner, create };
	}

	it("accepts the status and the unviewable referenced case it already holds", async () => {
		const { user, testCase, away, create } = await binnedAwayGoal("AS_CITED");
		await prisma.assuranceElement.update({
			where: { id: away.id },
			data: { deletedAt: new Date(), deletedById: user.id },
		});

		expectSuccess(await apply(user.id, testCase.id, [create({})]));

		expect((await row(away.id)).deletedAt).toBeNull();
	});

	it("accepts them when one batch deletes and creates the same element", async () => {
		const { user, testCase, away, create } = await binnedAwayGoal("AS_CITED");

		expectSuccess(
			await apply(user.id, testCase.id, [
				{ type: "delete", elementId: away.id },
				create({}),
			])
		);

		expect((await row(away.id)).deletedAt).toBeNull();
	});

	it("still refuses a status or a referenced case that is new", async () => {
		const { user, testCase, away, owner, create } =
			await binnedAwayGoal("ASSERTED");
		await prisma.assuranceElement.update({
			where: { id: away.id },
			data: { deletedAt: new Date(), deletedById: user.id },
		});
		const otherHidden = await createTestCase(owner.id);

		expectError(
			await apply(user.id, testCase.id, [
				create({ assertionStatus: "AS_CITED" }),
			])
		);
		expectError(
			await apply(user.id, testCase.id, [
				create({ moduleReferenceId: otherHidden.id }),
			])
		);
		expect((await row(away.id)).deletedAt).not.toBeNull();
	});

	it("clears the cited element when the referenced case changes", async () => {
		const { user, testCase, away } = await binnedAwayGoal("ASSERTED");
		const viewable = await createTestCase(user.id);
		const cited = await createTestElement(viewable.id, user.id, {
			elementType: "GOAL",
			name: "G1",
			role: "TOP_LEVEL",
		});
		await prisma.assuranceElement.update({
			where: { id: away.id },
			data: {
				deletedAt: new Date(),
				deletedById: user.id,
				citedElementId: cited.id,
			},
		});

		expectSuccess(
			await apply(user.id, testCase.id, [
				{
					type: "create",
					elementId: away.id,
					parentId: away.parentId,
					data: {
						id: away.id,
						type: "AWAY_GOAL",
						name: "AG1",
						description: "Away goal",
						inSandbox: false,
						assertionStatus: "ASSERTED",
						moduleReferenceId: viewable.id,
					},
				},
			])
		);

		expect(await row(away.id)).toMatchObject({
			moduleReferenceId: viewable.id,
			citedElementId: null,
		});
	});
});

describe("undoing and redoing a create", () => {
	it("deletes the new element on undo and writes it again on redo", async () => {
		const { user, testCase, goal } = await sharedEvidenceCase();
		const newId = "22222222-2222-4222-8222-222222222222";
		const create: ElementChange = {
			type: "create",
			elementId: newId,
			parentId: goal.id,
			data: {
				id: newId,
				type: "PROPERTY_CLAIM",
				name: "P7",
				description: "New claim",
				inSandbox: false,
			},
		};

		expectSuccess(await apply(user.id, testCase.id, [create]));
		expectSuccess(
			await apply(user.id, testCase.id, [{ type: "delete", elementId: newId }])
		);
		expect((await row(newId)).deletedAt).not.toBeNull();

		expectSuccess(await apply(user.id, testCase.id, [create]));

		expect(await row(newId)).toMatchObject({
			deletedAt: null,
			description: "New claim",
			level: 1,
		});
		expect(await prisma.assuranceElement.count({ where: { id: newId } })).toBe(
			1
		);
	});
});
