/**
 * Case Batch Restore
 *
 * How a batch removes elements and brings them back. A delete in a batch marks
 * the element, and everything live beneath it, as deleted (the same marks the
 * diagram's delete leaves), so its comments, health settings and other data
 * stay with the row. A create whose id belongs to a marked element of the same
 * case writes that row again instead of inserting a new one.
 */

import { parseContextEntries } from "@/lib/case/defined-terms";
import type { CreateElementData, ElementChange } from "@/lib/case/tree-diff";
import { prisma } from "@/lib/prisma";
import { isUniqueConstraintError } from "@/lib/prisma-errors";
import {
	type ContextEntry,
	isNamedContextEntry,
} from "@/lib/schemas/context-entry";
import { checkContextEntriesForCase } from "@/lib/services/context-entry-rules";
import { nullifyDanglingCitations } from "@/lib/services/element-service";
import {
	getDescendantIdsForRoots,
	type TxClient,
} from "@/lib/utils/tree-traversal";
import type { Prisma } from "@/src/generated/prisma";

type CreateChange = ElementChange & { type: "create" };
type UpdateChange = ElementChange & { type: "update" };
type DeleteChange = ElementChange & { type: "delete" };

/**
 * Thrown inside the batch's transaction when a create's id is already used by
 * an element, in this case or another. The message never says which case. It
 * is safe to show, and the answer is a conflict. Nothing is written.
 */
class IdInUseError extends Error {
	constructor(elementId: string) {
		super(`The id ${elementId} is already in use`);
	}
}

/**
 * Thrown inside the batch's transaction when a create would bring an element
 * back as another type. Its message names the element and is safe to show.
 * Nothing is written.
 */
class ElementTypeChangeError extends Error {
	constructor(label: string) {
		super(
			`Element ${label} cannot be brought back as a different type: its type cannot change`
		);
	}
}

/**
 * What a caller is told when the batch ended on one of the refusals above: the
 * id in use is a conflict, a type change a validation failure. Any other error
 * gives `undefined`.
 */
export function restoreRefusal(
	error: unknown
): { error: string; conflictDetected?: boolean } | undefined {
	if (error instanceof IdInUseError) {
		return { error: error.message, conflictDetected: true };
	}
	if (error instanceof ElementTypeChangeError) {
		return { error: error.message };
	}
	return undefined;
}

/**
 * Thrown inside the batch's transaction when the elements it was checked
 * against are no longer as they were: fewer elements were found live than the
 * batch lists for deletion, or the status or referenced case of an element
 * being brought back differs from what the checks read. Another change to the
 * case got in after the checks. Nothing is written, and the answer is the same
 * conflict as for any other change that got in first.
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
 * elements are cleared and flagged, as the diagram's delete does. Returns the
 * ids of the elements it was asked to mark and those beneath them.
 */
export async function markDeleted(
	tx: TxClient,
	caseId: string,
	userId: string,
	deletes: DeleteChange[]
): Promise<string[]> {
	if (deletes.length === 0) {
		return [];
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
	return ids;
}

/**
 * Takes off each row the batch marked as deleted every named context entry
 * whose id the batch's creates or updates put on another element, so an entry
 * id is stored once while the batch's result stands. The row's other entries
 * stay. An Undo writes the whole element again, so the entry returns with it.
 */
export async function takeMovedEntriesOff(
	tx: TxClient,
	markedIds: string[],
	creates: CreateChange[],
	updates: UpdateChange[]
): Promise<void> {
	const carrierOf = new Map<string, string>();
	for (const change of [...creates, ...updates]) {
		for (const entry of change.data.context ?? []) {
			if (isNamedContextEntry(entry)) {
				carrierOf.set(entry.id, change.elementId);
			}
		}
	}
	if (carrierOf.size === 0 || markedIds.length === 0) {
		return;
	}
	const rows = await tx.assuranceElement.findMany({
		where: { id: { in: markedIds } },
		select: { id: true, context: true },
	});
	for (const row of rows) {
		const entries = parseContextEntries(row.context);
		const kept = entries.filter(
			(entry) =>
				!isNamedContextEntry(entry) ||
				(carrierOf.get(entry.id) ?? row.id) === row.id
		);
		if (kept.length < entries.length) {
			await tx.assuranceElement.update({
				where: { id: row.id },
				data: { context: kept },
			});
		}
	}
}

/** What a stored element holds that decides how a create of its id is checked and written. */
export interface StoredForCreate {
	assertionStatus: string | null;
	elementType: string;
	id: string;
	moduleReferenceId: string | null;
	name: string | null;
}

/** The columns read for `StoredForCreate`. */
const STORED_FOR_CREATE = {
	id: true,
	assertionStatus: true,
	elementType: true,
	moduleReferenceId: true,
	name: true,
} as const;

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
		select: STORED_FOR_CREATE,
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

/**
 * The marked elements of the case that a batch's creates bring back, by id.
 * Each element the checks before the transaction read (`before`) must be found
 * marked here with the same status and referenced case: otherwise another
 * change got in after the checks, and the batch ends. Elements the checks did
 * not read were held to the stricter check for new ones.
 */
export async function findMarkedForCreates(
	tx: TxClient,
	caseId: string,
	creates: CreateChange[],
	before: Map<string, StoredForCreate>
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
		select: STORED_FOR_CREATE,
	});
	const now = new Map(rows.map((row) => [row.id, row]));
	for (const [id, row] of before) {
		const current = now.get(id);
		if (
			!current ||
			statusOrDefault(current.assertionStatus) !==
				statusOrDefault(row.assertionStatus) ||
			current.moduleReferenceId !== row.moduleReferenceId
		) {
			throw new ListedElementsMissingError();
		}
	}
	return now;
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

/** What each field a restore always writes holds when the create leaves it out. */
const EMPTY_VALUES = {
	name: null,
	inSandbox: false,
	parentId: null,
	role: null,
	assertionStatus: null,
	assumption: null,
	justification: null,
	context: [],
	url: null,
	level: null,
	moduleReferenceId: null,
	moduleEmbedType: null,
	modulePublicSummary: null,
	isDefeater: false,
	defeatsElementId: null,
	isPlaceholder: false,
} as const;

/** The fields a restore always writes, each empty when the create leaves it out. */
function writtenFields(
	data: Prisma.AssuranceElementUncheckedCreateInput
): Prisma.AssuranceElementUncheckedUpdateInput {
	const given: Record<string, unknown> = { ...data };
	const written: Record<string, unknown> = {
		elementType: data.elementType,
		description: data.description,
	};
	for (const [field, empty] of Object.entries(EMPTY_VALUES)) {
		written[field] = given[field] ?? empty;
	}
	return written as Prisma.AssuranceElementUncheckedUpdateInput;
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
		if (stored.elementType !== data.elementType) {
			throw new ElementTypeChangeError(stored.name ?? stored.id);
		}
		await tx.assuranceElement.update({
			where: { id: stored.id },
			data: restoredData(data, stored),
		});
		return;
	}
	try {
		await tx.assuranceElement.create({ data });
	} catch (error) {
		// The element table's only unique column is its id.
		if (isUniqueConstraintError(error)) {
			throw new IdInUseError(String(data.id));
		}
		throw error;
	}
}

/**
 * Named context entries: every element's names unique, and every id used once
 * in the case, judged on the state the case will be in after the whole batch.
 * A batch that deletes an element (or removes an entry) and creates the same
 * entry again therefore passes. A batch that carries no named entry cannot add
 * a clash, so it does not read the case's context at all.
 */
export async function validateContextEntries(
	caseId: string,
	creates: CreateChange[],
	updates: UpdateChange[],
	deletes: DeleteChange[]
): Promise<string | null> {
	const carriesNamedEntry = [...creates, ...updates].some((change) =>
		(change.data.context ?? []).some(isNamedContextEntry)
	);
	if (!carriesNamedEntry) {
		return null;
	}
	// Every element of the case, including those in the bin, whose entries
	// would come back on a restore.
	const rows = await prisma.assuranceElement.findMany({
		where: { caseId },
		select: { id: true, context: true },
	});
	const finalContext = new Map<string, ContextEntry[]>(
		rows.map((row) => [row.id, parseContextEntries(row.context)])
	);
	for (const change of deletes) {
		finalContext.delete(change.elementId);
	}
	for (const change of creates) {
		finalContext.set(change.elementId, change.data.context ?? []);
	}
	for (const change of updates) {
		if (change.data.context !== undefined) {
			finalContext.set(change.elementId, change.data.context);
		}
	}
	return checkContextEntriesForCase(finalContext.values()) ?? null;
}
