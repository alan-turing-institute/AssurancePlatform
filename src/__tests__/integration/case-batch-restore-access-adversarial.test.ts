import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockAuth, mockNoAuth } from "../utils/auth-helpers";
import {
	applyOrThrow,
	claimCreate,
	twoClaimCase,
} from "../utils/json-undo-kit";
import { postBatch, stored } from "../utils/placeholder-kit";
import {
	createTestPermission,
	createTestUser,
} from "../utils/prisma-factories";

/**
 * Who may use the batch route's way of bringing an element back: a create
 * whose id is an element in the bin.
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

/** A case whose first claim its owner deleted in the JSON editor. */
async function caseWithDeletedClaim() {
	const world = await twoClaimCase();
	await applyOrThrow(world.owner.id, world.kase.id, [
		{ type: "delete", elementId: world.first.id },
	]);
	return { ...world, deleted: await stored(world.first.id) };
}

async function signIn(user: { email: string; id: string; username: string }) {
	await mockAuth(user.id, user.username, user.email);
}

/** The status and the body of an answer. */
async function answerOf(response: Response) {
	return { status: response.status, body: await response.json() };
}

describe("an editor of one case and a deleted element of another", () => {
	it("cannot bring it back, overwrite it, or tell it apart from a live one", async () => {
		const own = await twoClaimCase();
		const victim = await caseWithDeletedClaim();
		await signIn(own.owner);
		const overwrite = claimCreate(
			{ ...victim.deleted, description: "Written by someone else" },
			own.goal.id
		);

		const intoOwnCase = await answerOf(
			await postBatch(own.kase.id, [overwrite])
		);
		const intoVictimCase = await postBatch(victim.kase.id, [
			claimCreate(victim.deleted, victim.goal.id),
		]);
		const asUpdate = await postBatch(own.kase.id, [
			{
				type: "update",
				elementId: victim.deleted.id,
				data: { description: "Written by someone else" },
			},
		]);
		const liveOne = await answerOf(
			await postBatch(own.kase.id, [
				claimCreate(
					{ ...victim.second, description: "Written by someone else" },
					own.goal.id
				),
			])
		);

		expect(intoOwnCase.status).not.toBe(200);
		expect(intoVictimCase.status).toBe(403);
		expect(asUpdate.status).not.toBe(200);
		// The answers are the same words; each names the id the create used.
		expect(intoOwnCase.status).toBe(liveOne.status);
		expect(JSON.stringify(intoOwnCase.body)).toBe(
			JSON.stringify(liveOne.body).replace(victim.second.id, victim.deleted.id)
		);
		expect(JSON.stringify(intoOwnCase.body)).not.toContain(victim.kase.id);
		expect(await stored(victim.deleted.id)).toEqual(victim.deleted);
		expect(await stored(victim.second.id)).toEqual(victim.second);
	});
});

describe("bringing an element back without edit access", () => {
	it.each([
		["a viewer", "VIEW", 403],
		["a commenter", "COMMENT", 403],
		["someone with no access", null, 403],
		["someone signed out", "signed out", 401],
	] as const)("is refused for %s and leaves the element in the bin", async (_who, access, status) => {
		const world = await caseWithDeletedClaim();
		const caller = await createTestUser();
		if (access === "VIEW" || access === "COMMENT") {
			await createTestPermission(
				world.kase.id,
				caller.id,
				world.owner.id,
				access
			);
		}
		if (access !== "signed out") {
			await signIn(caller);
		}

		const response = await postBatch(world.kase.id, [
			claimCreate(world.deleted, world.goal.id),
		]);

		expect(response.status).toBe(status);
		expect(await stored(world.deleted.id)).toEqual(world.deleted);
	});
});
