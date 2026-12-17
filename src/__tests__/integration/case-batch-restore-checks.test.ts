import { describe, expect, it } from "vitest";
import prisma from "@/lib/prisma";
import {
	findMarkedForCreates,
	ListedElementsMissingError,
	readStoredForCreates,
} from "@/lib/services/case-batch-restore";
import {
	applyOrThrow,
	claimCreate,
	twoClaimCase,
} from "../utils/json-undo-kit";

/**
 * What the transaction of a batch checks again about an element it brings
 * back, and where the element is put.
 */

describe("values read before the transaction", () => {
	it("end the batch with the conflict answer when the transaction finds them changed", async () => {
		const world = await twoClaimCase();
		const creates = [claimCreate(world.first, world.goal.id)].map(
			(change) => change as typeof change & { type: "create" }
		);
		const deletes = [{ type: "delete" as const, elementId: world.first.id }];
		const read = await readStoredForCreates(world.kase.id, creates, deletes);
		await applyOrThrow(world.owner.id, world.kase.id, deletes);

		// Unchanged: the transaction finds what the checks read.
		await prisma.$transaction(async (tx) => {
			const found = await findMarkedForCreates(
				tx,
				world.kase.id,
				creates,
				read
			);
			expect([...found.keys()]).toEqual([world.first.id]);
		});

		// Another change to the status gets in after the checks.
		await prisma.assuranceElement.update({
			where: { id: world.first.id },
			data: { assertionStatus: "ASSUMED" },
		});
		await expect(
			prisma.$transaction((tx) =>
				findMarkedForCreates(tx, world.kase.id, creates, read)
			)
		).rejects.toBeInstanceOf(ListedElementsMissingError);
	});
});

describe("an element brought back under a different parent", () => {
	it("is written under the parent the create names", async () => {
		const world = await twoClaimCase();
		await applyOrThrow(world.owner.id, world.kase.id, [
			{ type: "delete", elementId: world.first.id },
		]);

		await applyOrThrow(world.owner.id, world.kase.id, [
			claimCreate(world.first, world.second.id),
		]);

		const row = await prisma.assuranceElement.findUniqueOrThrow({
			where: { id: world.first.id },
		});
		expect(row.deletedAt).toBeNull();
		expect(row.parentId).toBe(world.second.id);
	});
});
