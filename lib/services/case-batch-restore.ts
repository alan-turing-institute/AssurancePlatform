/**
 * Case Batch Restore
 *
 * How a batch removes elements and brings them back. A delete in a batch marks
 * the element, and everything live beneath it, as deleted (the same marks the
 * diagram's delete leaves), so its comments, health settings and other data
 * stay with the row. A create whose id belongs to a marked element of the same
 * case writes that row again instead of inserting a new one.
 */

import type { CreateElementData, ElementChange } from "@/lib/case/tree-diff";
import { prisma } from "@/lib/prisma";
import { nullifyDanglingCitations } from "@/lib/services/element-service";
import {
	getDescendantIdsForRoots,
	type TxClient,
} from "@/lib/utils/tree-traversal";
import type { Prisma } from "@/src/generated/prisma";

type CreateChange = ElementChange & { type: "create" };
type DeleteChange = ElementChange & { type: "delete" };

/**
 * Thrown inside the batch's transaction when fewer elements were found live
 * than the batch lists for deletion: another change to the case removed some
 * of them after the batch was checked. Nothing is written, and the answer is
 * the same conflict as for any other change that got in first.
 */
export class ListedElementsMissingError extends Error {
	constructor() {
		super("The case changed while the batch was applied");
	}
}

/**
 * Marks the listed elements, and every live element beneath them, as deleted
 * by `userId`. Elements already marked beneath them keep their own marks.
 * Every listed element must be found live: if fewer are, the batch is rolled
 * back rather than deleting less than it was asked to. Citations of the marked
 * elements are cleared and flagged, as the diagram's delete does.
 */
export async function markDeleted(
	tx: TxClient,
	caseId: string,
	userId: string,
	deletes: DeleteChange[]
): Promise<void> {
	if (deletes.length === 0) {
		return;
	}
	const listed = deletes.map((change) => change.elementId);
	const live = await tx.assuranceElement.findMany({
		where: { id: { in: listed }, caseId, deletedAt: null },
		select: { id: true },
	});
	if (live.length < listed.length) {
		throw new ListedElementsMissingError();
	}
	const beneath = await getDescendantIdsForRoots(listed, tx);
	const marked = new Set(listed);
	for (const ids of beneath.values()) {
		for (const id of ids) {
			marked.add(id);
		}
	}
	const ids = [...marked];
	await tx.assuranceElement.updateMany({
		where: { id: { in: ids }, caseId, deletedAt: null },
		data: { deletedAt: new Date(), deletedById: userId },
	});
	await nullifyDanglingCitations(tx, ids);
}

/** What a stored element holds that decides how a create of its id is checked and written. */
export interface StoredForCreate {
	assertionStatus: string | null;
	id: string;
	moduleReferenceId: string | null;
}

/**
 * The elements of this case whose ids the batch's creates use and that the
 * batch brings back: those already marked as deleted, and those the same batch
 * deletes. Read before the transaction, for the checks of what a create
 * declares.
 */
export async function readStoredForCreates(
	caseId: string,
	creates: CreateChange[],
	deletes: DeleteChange[]
): Promise<Map<string, StoredForCreate>> {
	if (creates.length === 0) {
		return new Map();
	}
	const rows = await prisma.assuranceElement.findMany({
		where: {
			caseId,
			id: { in: creates.map((change) => change.elementId) },
			OR: [
				{ deletedAt: { not: null } },
				{ id: { in: deletes.map((change) => change.elementId) } },
			],
		},
		select: { id: true, assertionStatus: true, moduleReferenceId: true },
	});
	return new Map(rows.map((row) => [row.id, row]));
}

/** An unset status is the default, asserted. */
function statusOrDefault(status: string | null | undefined): string {
	return status ?? "ASSERTED";
}

/**
 * The creates as the checks of declared values should see them: a status or a
 * referenced case that equals what the element being brought back already
 * holds is not a new declaration, so it is left out of the copy. Other values
 * and creates of new elements are unchanged.
 */
export function creatingNewDeclarations(
	creates: CreateChange[],
	stored: Map<string, StoredForCreate>
): CreateChange[] {
	return creates.map((change) => {
		const row = stored.get(change.elementId);
		if (!row) {
			return change;
		}
		const data: CreateElementData = { ...change.data };
		if (
			data.assertionStatus !== undefined &&
			statusOrDefault(data.assertionStatus) ===
				statusOrDefault(row.assertionStatus)
		) {
			data.assertionStatus = undefined;
		}
		if (data.moduleReferenceId === (row.moduleReferenceId ?? undefined)) {
			data.moduleReferenceId = undefined;
		}
		return { ...change, data };
	});
}

/** The marked elements of the case that a batch's creates bring back, by id. */
export async function findMarkedForCreates(
	tx: TxClient,
	caseId: string,
	creates: CreateChange[]
): Promise<Map<string, StoredForCreate>> {
	if (creates.length === 0) {
		return new Map();
	}
	const rows = await tx.assuranceElement.findMany({
		where: {
			caseId,
			deletedAt: { not: null },
			id: { in: creates.map((change) => change.elementId) },
		},
		select: { id: true, assertionStatus: true, moduleReferenceId: true },
	});
	return new Map(rows.map((row) => [row.id, row]));
}

/**
 * What writing a marked element again sets. The marks are cleared, and every
 * field of the create is written: one the create leaves out becomes empty.
 * Left as stored are the web addresses, the cited element (unless the
 * referenced case changes), the pattern markers, the creator, the dates, and
 * the hint of an element that is not a placeholder. A target set clears the
 * flag that its challenge had broken.
 */
function restoredData(
	data: Prisma.AssuranceElementUncheckedCreateInput,
	stored: StoredForCreate
): Prisma.AssuranceElementUncheckedUpdateInput {
	return {
		...writtenFields(data),
		...keptUnlessChanged(data, stored),
		deletedAt: null,
		deletedById: null,
	};
}

/** The fields a restore always writes, each empty when the create leaves it out. */
function writtenFields(
	data: Prisma.AssuranceElementUncheckedCreateInput
): Prisma.AssuranceElementUncheckedUpdateInput {
	return {
		elementType: data.elementType,
		name: data.name ?? null,
		description: data.description,
		inSandbox: data.inSandbox ?? false,
		parentId: data.parentId ?? null,
		role: data.role ?? null,
		assertionStatus: data.assertionStatus ?? null,
		assumption: data.assumption ?? null,
		justification: data.justification ?? null,
		context: data.context ?? [],
		url: data.url ?? null,
		level: data.level ?? null,
		moduleReferenceId: data.moduleReferenceId ?? null,
		moduleEmbedType: data.moduleEmbedType ?? null,
		modulePublicSummary: data.modulePublicSummary ?? null,
		isDefeater: data.isDefeater ?? false,
		defeatsElementId: data.defeatsElementId ?? null,
		isPlaceholder: data.isPlaceholder ?? false,
	};
}

/**
 * The fields a restore writes only in some cases: the flag of a broken
 * challenge when a target is set, the hint of a placeholder, and the cited
 * element when the referenced case changes.
 */
function keptUnlessChanged(
	data: Prisma.AssuranceElementUncheckedCreateInput,
	stored: StoredForCreate
): Prisma.AssuranceElementUncheckedUpdateInput {
	const changes: Prisma.AssuranceElementUncheckedUpdateInput = {};
	if (data.defeatsElementId) {
		changes.defeatsDangling = false;
	}
	if (data.isPlaceholder) {
		changes.placeholderHint = data.placeholderHint ?? null;
	}
	if ((data.moduleReferenceId ?? null) !== stored.moduleReferenceId) {
		changes.citedElementId = null;
	}
	return changes;
}

/**
 * Writes one create of a batch: inserts a new element, or, when `stored` is
 * the marked element of the same id, writes that element again.
 */
export async function writeCreated(
	tx: TxClient,
	data: Prisma.AssuranceElementUncheckedCreateInput,
	stored: StoredForCreate | undefined
): Promise<void> {
	if (stored) {
		await tx.assuranceElement.update({
			where: { id: stored.id },
			data: restoredData(data, stored),
		});
		return;
	}
	await tx.assuranceElement.create({ data });
}
