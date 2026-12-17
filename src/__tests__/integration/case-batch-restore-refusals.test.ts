import { beforeEach, describe, expect, it, vi } from "vitest";
import prisma from "@/lib/prisma";
import { mockAuth, mockNoAuth } from "../utils/auth-helpers";
import {
	applyOrThrow,
	claimCreate,
	editAsJson,
	nodeOf,
	removeNode,
	twoClaimCase,
} from "../utils/json-undo-kit";
import { postBatch, putElement, stored } from "../utils/placeholder-kit";
import { createTestElement } from "../utils/prisma-factories";

/**
 * The batch route's answers for creates that cannot bring an element back, and
 * a named context entry moved off an element the same edit deletes.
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

const MOVED_ENTRY = { id: "k3f9x2m7qa", name: "Scope", text: "The system" };
const LATER_ENTRY = { id: "p4n8c2d6xz", name: "Operator", text: "A person" };
const NAMES_ANOTHER_CASE = /another case|other case/i;

async function signedInWorld() {
	const world = await twoClaimCase();
	await mockAuth(world.owner.id, world.owner.username, world.owner.email);
	return world;
}

/** The case's rows and its version, to show a refused batch wrote nothing. */
async function snapshotOf(caseId: string) {
	const [elements, kase] = await Promise.all([
		prisma.assuranceElement.findMany({
			where: { caseId },
			orderBy: { id: "asc" },
		}),
		prisma.assuranceCase.findUniqueOrThrow({ where: { id: caseId } }),
	]);
	return { elements, updatedAt: kase.updatedAt };
}

describe("a named context entry moved off an element the same edit deletes", () => {
	it("leaves later edits free to carry named entries, and Undo puts the entry back where it was", async () => {
		const world = await signedInWorld();
		await prisma.assuranceElement.update({
			where: { id: world.first.id },
			data: { context: [MOVED_ENTRY] },
		});

		const { step } = await editAsJson(world.owner.id, world.kase.id, (tree) => {
			nodeOf(tree, world.second.id).context = [MOVED_ENTRY];
			removeNode(tree, world.first.id);
		});

		const later = await postBatch(world.kase.id, [
			{
				type: "update",
				elementId: world.goal.id,
				data: { context: [LATER_ENTRY] },
			},
		]);
		expect(later.status).toBe(200);
		const reworded = { ...MOVED_ENTRY, text: "The system, reworded" };
		const single = await putElement(world.second.id, { context: [reworded] });
		expect(single.status).toBe(200);

		await applyOrThrow(world.owner.id, world.kase.id, step.undo);
		const first = await stored(world.first.id);
		expect(first.deletedAt).toBeNull();
		expect(first.context).toEqual([MOVED_ENTRY]);
		expect((await stored(world.second.id)).context).toEqual([]);
	});
});

describe("a create through the batch route whose id is already taken", () => {
	it("answers 409 naming the element when the id is a live element of the case, and writes nothing", async () => {
		const world = await signedInWorld();
		const before = await snapshotOf(world.kase.id);

		const response = await postBatch(world.kase.id, [
			claimCreate(
				{ ...world.first, description: "Overwritten" },
				world.goal.id
			),
		]);

		expect(response.status).toBe(409);
		expect((await response.json()).error).toContain(world.first.id);
		expect(await snapshotOf(world.kase.id)).toEqual(before);
	});

	it("does not say the id belongs to another case, and leaves that case alone", async () => {
		const world = await signedInWorld();
		const other = await twoClaimCase();
		const before = await snapshotOf(other.kase.id);

		const response = await postBatch(world.kase.id, [
			claimCreate(other.first, world.goal.id),
		]);

		expect(response.status).not.toBe(200);
		const text = JSON.stringify(await response.json());
		expect(text).not.toContain(other.kase.id);
		expect(text).not.toContain(other.kase.name);
		expect(text).not.toMatch(NAMES_ANOTHER_CASE);
		expect(await snapshotOf(other.kase.id)).toEqual(before);
	});
});

describe("bringing an element back as another type", () => {
	it("is refused with a 4xx and writes nothing", async () => {
		const world = await signedInWorld();
		await createTestElement(world.kase.id, world.owner.id, {
			elementType: "PROPERTY_CLAIM",
			name: "P1.1",
			description: "Beneath the first claim",
			parentId: world.first.id,
		});
		await applyOrThrow(world.owner.id, world.kase.id, [
			{ type: "delete", elementId: world.first.id },
		]);
		const before = await snapshotOf(world.kase.id);

		const response = await postBatch(world.kase.id, [
			claimCreate(
				{ id: world.first.id, name: "S1", description: "Now a strategy" },
				world.goal.id,
				"STRATEGY"
			),
		]);

		expect(response.status).toBeGreaterThanOrEqual(400);
		expect(response.status).toBeLessThan(500);
		expect(await snapshotOf(world.kase.id)).toEqual(before);
	});
});
