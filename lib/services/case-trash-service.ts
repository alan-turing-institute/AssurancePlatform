import { calculateDaysRemaining, TRASH_RETENTION_DAYS } from "@/lib/constants";
import { logger } from "@/lib/logger";
import { toMediaKey } from "@/lib/media-key";
import { prisma } from "@/lib/prisma";
import type { DeleteCaseOptionsInput } from "@/lib/schemas/case-trash";
import { publishedSnapshotMetaSchema } from "@/lib/schemas/publishable-item";
import { deleteCaseScreenshotKey } from "@/lib/services/case-image-service";
import { deleteCaseFeatureImageKey } from "@/lib/services/case-information-service";
import { requireCronSecret } from "@/lib/services/cron-auth";
import {
	archivePublishedCopies,
	DRAFT_PUBLISH_FIELDS,
	deleteMediaKeys,
	extractPublishedImageKey,
	removePublishedCopies,
} from "@/lib/services/publish-service";
import { sseConnectionManager } from "@/lib/services/sse-connection-manager";
import type { ServiceResult } from "@/types/service";

const log = logger.child({ component: "case-trash-service" });

/** Thrown inside `softDeleteCase`'s transaction when the deletion-fields update matches zero rows — the case was already trashed by a concurrent call. */
class CaseAlreadyInTrashError extends Error {}

// ============================================
// OUTPUT INTERFACES
// ============================================

export interface TrashedCaseResponse {
	createdAt: string;
	daysRemaining: number;
	deletedAt: string;
	description: string | null;
	id: string;
	name: string;
}

export interface TrashListResponse {
	cases: TrashedCaseResponse[];
}

export interface PurgeResult {
	cutoffDate: string;
	purgedCount: number;
}

/** `softDeleteCase`'s options — the same shape `deleteCaseOptionsSchema` validates at the action layer, so the two never drift apart. */
export type SoftDeleteCaseOptions = DeleteCaseOptionsInput;

export interface ArchivedCopyResponse {
	archivedAt: string;
	id: string;
	slug: string;
	title: string;
}

// ============================================
// HELPER FUNCTIONS
// ============================================

/**
 * Validates that user owns the case.
 */
async function validateCaseOwner(
	userId: string,
	caseId: string
): Promise<
	{ valid: true; deletedAt: Date | null } | { valid: false; error: string }
> {
	const existingCase = await prisma.assuranceCase.findUnique({
		where: { id: caseId },
		select: {
			createdById: true,
			deletedAt: true,
		},
	});

	if (!existingCase) {
		return { valid: false, error: "Permission denied" };
	}

	if (existingCase.createdById !== userId) {
		return { valid: false, error: "Permission denied" };
	}

	return { valid: true, deletedAt: existingCase.deletedAt };
}

interface CaseImageKeys {
	feature: string | null;
	/** Media keys that a surviving published snapshot of any case still names. */
	keep: Set<string>;
	screenshot: string | null;
}

type CaseImageDb = Pick<
	typeof prisma,
	"assuranceCase" | "publishedAssuranceCase"
>;

/** Reads each case's own stored screenshot and feature-image values. */
async function readStoredImageValues(
	db: CaseImageDb,
	caseIds: string[]
): Promise<Map<string, CaseImageKeys>> {
	const cases = await db.assuranceCase.findMany({
		where: { id: { in: caseIds } },
		select: {
			id: true,
			caseImage: { select: { imageUrl: true } },
			caseInformation: { select: { featureImageUrl: true } },
		},
	});
	const result = new Map<string, CaseImageKeys>();
	for (const row of cases) {
		result.set(row.id, {
			screenshot: row.caseImage?.imageUrl ?? null,
			feature: row.caseInformation?.featureImageUrl ?? null,
			keep: new Set(),
		});
	}
	return result;
}

/** Reads the published snapshots of the given cases. */
function readOwnSnapshots(db: CaseImageDb, caseIds: string[]) {
	return db.publishedAssuranceCase.findMany({
		where: { assuranceCaseId: { in: caseIds } },
		select: { assuranceCaseId: true, content: true },
	});
}

/**
 * Reads snapshots of any case that name one of these cases' live keys, since
 * Discover serves whatever key a snapshot names.
 */
function readForeignSnapshots(db: CaseImageDb, caseIds: string[]) {
	return db.publishedAssuranceCase.findMany({
		where: {
			OR: caseIds.map((id) => ({
				content: {
					path: ["caseInformation", "featureImageUrl"],
					string_contains: `cases/${id}/`,
				},
			})),
		},
		select: { content: true },
	});
}

/** Returns the feature-image URL a snapshot's content names, if any. */
function snapshotFeatureUrl(content: unknown): string | null {
	const parsed = publishedSnapshotMetaSchema.safeParse(content);
	return parsed.success
		? (parsed.data.caseInformation?.featureImageUrl ?? null)
		: null;
}

/** Normalises a URL to a media key and adds it to a case's keep set. */
function addKeepKey(
	result: Map<string, CaseImageKeys>,
	caseId: string,
	url: string
): void {
	result.get(caseId)?.keep.add(toMediaKey(url));
}

/** Adds a snapshot's key to the keep set of each case whose folder holds it. */
function addForeignKeepKey(
	result: Map<string, CaseImageKeys>,
	caseIds: string[],
	url: string
): void {
	const key = toMediaKey(url);
	for (const id of caseIds) {
		if (key.startsWith(`cases/${id}/`)) {
			result.get(id)?.keep.add(key);
		}
	}
}

/**
 * Reads, for each case, the stored screenshot and feature-image values plus
 * the feature-image keys that surviving published snapshots still name. Must
 * run before the case rows are deleted, because the image rows cascade.
 */
async function readCaseImageKeys(
	db: CaseImageDb,
	caseIds: string[]
): Promise<Map<string, CaseImageKeys>> {
	if (caseIds.length === 0) {
		return new Map();
	}
	const [result, snapshots, foreignSnapshots] = await Promise.all([
		readStoredImageValues(db, caseIds),
		readOwnSnapshots(db, caseIds),
		readForeignSnapshots(db, caseIds),
	]);
	for (const snapshot of snapshots) {
		const url = snapshotFeatureUrl(snapshot.content);
		if (url && snapshot.assuranceCaseId) {
			addKeepKey(result, snapshot.assuranceCaseId, url);
		}
	}
	for (const snapshot of foreignSnapshots) {
		const url = snapshotFeatureUrl(snapshot.content);
		if (url) {
			addForeignKeepKey(result, caseIds, url);
		}
	}
	return result;
}

/**
 * Deletes a purged case's screenshot and feature-image files, best effort:
 * the rows are already gone, so a failed delete is logged and the purge
 * still succeeds. A key that a surviving published snapshot of any case still
 * names is left in place.
 */
async function deleteCaseImageFiles(
	caseId: string,
	keys: CaseImageKeys
): Promise<void> {
	const candidates = [
		{ stored: keys.screenshot, remove: deleteCaseScreenshotKey },
		{ stored: keys.feature, remove: deleteCaseFeatureImageKey },
	];
	for (const { stored, remove } of candidates) {
		if (!stored || keys.keep.has(toMediaKey(stored))) {
			continue;
		}
		try {
			await remove(caseId, stored);
		} catch (error) {
			log.warn("Failed to delete a purged case's image file", {
				caseId,
				error,
			});
		}
	}
}

// ============================================
// SERVICE FUNCTIONS
// ============================================

/**
 * Lists all trashed cases for a user.
 * Only returns cases owned by the user (not shared cases).
 */
export async function listTrashedCases(
	userId: string
): ServiceResult<TrashListResponse> {
	try {
		const trashedCases = await prisma.assuranceCase.findMany({
			where: {
				createdById: userId,
				deletedAt: { not: null },
			},
			select: {
				id: true,
				name: true,
				description: true,
				createdAt: true,
				deletedAt: true,
			},
			orderBy: {
				deletedAt: "desc",
			},
		});

		const cases = trashedCases.map((caseItem) => {
			const deletedAt = caseItem.deletedAt as Date;
			return {
				id: caseItem.id,
				name: caseItem.name,
				description: caseItem.description,
				createdAt: caseItem.createdAt.toISOString(),
				deletedAt: deletedAt.toISOString(),
				daysRemaining: calculateDaysRemaining(deletedAt),
			};
		});

		return { data: { cases } };
	} catch (error) {
		log.error("Failed to list trashed cases", { error });
		return { error: "Failed to fetch trash" };
	}
}

/**
 * Soft-deletes a case (moves to trash). Requires ADMIN permission on the
 * case.
 *
 * When the case has a current published copy, `options.publishedCopy`
 * chooses what happens to it: `"remove"` (the default, and the pre-existing
 * behaviour) deletes the Discover copy; `"archive"` keeps it, marked
 * archived, owned by the case's creator — never the caller, so an Admin
 * collaborator who trashes someone else's case cannot make themselves the
 * copy's future remover.
 */
export async function softDeleteCase(
	userId: string,
	caseId: string,
	options?: SoftDeleteCaseOptions
): ServiceResult {
	const { canAccessCase } = await import("@/lib/permissions");
	const publishedCopy = options?.publishedCopy ?? "remove";

	// Check permission - only ADMIN can delete. `includeTrashed: true` so an
	// already-trashed case still reaches the ADMIN check below, instead of
	// being hidden by the default trash-invisibility gate: that lets this
	// function report its own distinct "Case is already in trash" error.
	const hasAccess = await canAccessCase({ userId, caseId }, "ADMIN", {
		includeTrashed: true,
	});
	if (!hasAccess) {
		return { error: "Permission denied" };
	}

	try {
		// Check if case exists and is not already deleted
		const existingCase = await prisma.assuranceCase.findUnique({
			where: { id: caseId },
			select: { createdById: true, deletedAt: true },
		});

		if (!existingCase) {
			return { error: "Case not found" };
		}

		if (existingCase.deletedAt) {
			return { error: "Case is already in trash" };
		}

		let removedKeys: string[] = [];
		await prisma.$transaction(async (tx) => {
			// Matches only a case not already in Trash — closes the race against
			// a concurrent trash of the same case between the check above and
			// this transaction committing.
			const updateResult = await tx.assuranceCase.updateMany({
				where: { id: caseId, deletedAt: null },
				data: { deletedAt: new Date(), deletedById: userId },
			});
			if (updateResult.count === 0) {
				throw new CaseAlreadyInTrashError();
			}

			const currentPublished = await tx.publishedAssuranceCase.findFirst({
				where: { assuranceCaseId: caseId, isCurrent: true },
				select: { id: true },
			});
			if (currentPublished) {
				removedKeys =
					publishedCopy === "archive"
						? await archivePublishedCopies(
								tx,
								[caseId],
								existingCase.createdById
							)
						: await removePublishedCopies(tx, [caseId]);
			}
		});

		// A case in the bin is hidden from everyone, so every open stream on it
		// ends; this does not wait for the stored copies to be deleted
		await sseConnectionManager.recheckConnections({ caseId });
		await deleteMediaKeys(removedKeys);

		return { data: true };
	} catch (error) {
		if (error instanceof CaseAlreadyInTrashError) {
			return { error: "Case is already in trash" };
		}
		log.error("Failed to soft-delete case", { error });
		return { error: "Failed to delete case" };
	}
}

/**
 * Restores a case from trash. Only the case owner can restore.
 *
 * If the case's published copy was archived (rather than removed) when it
 * was trashed, restoring it also un-archives that copy: it goes live again
 * at the same address, and the next "Update published version" refreshes
 * it as normal. A no-op when there is no archived copy (removed already,
 * or never published).
 */
export async function restoreCase(
	userId: string,
	caseId: string
): ServiceResult {
	const validation = await validateCaseOwner(userId, caseId);

	if (!validation.valid) {
		return { error: validation.error };
	}

	if (!validation.deletedAt) {
		return { error: "Case is not in trash" };
	}

	try {
		await prisma.$transaction(async (tx) => {
			await tx.assuranceCase.update({
				where: { id: caseId },
				data: {
					deletedAt: null,
					deletedById: null,
				},
			});
			await tx.publishedAssuranceCase.updateMany({
				where: { assuranceCaseId: caseId, archivedAt: { not: null } },
				data: { archivedAt: null, archivedOwnerId: null },
			});
		});

		return { data: true };
	} catch (error) {
		log.error("Failed to restore case", { error });
		return { error: "Failed to restore case" };
	}
}

/**
 * Permanently deletes a case from trash.
 * Only the case owner can purge. Case must be in trash.
 */
export async function purgeCase(userId: string, caseId: string): ServiceResult {
	const validation = await validateCaseOwner(userId, caseId);

	if (!validation.valid) {
		return { error: validation.error };
	}

	if (!validation.deletedAt) {
		return {
			error: "Case must be in trash before it can be permanently deleted",
		};
	}

	try {
		// The image rows cascade with the case, so their keys are read in the
		// same transaction that deletes it. The case row is locked first and
		// must still be in Trash: a case restored since the check above is left
		// untouched.
		const outcome = await prisma.$transaction(async (tx) => {
			const locked = await tx.$queryRaw<{ id: string }[]>`
				SELECT id FROM assurance_cases
				WHERE id = ${caseId} AND deleted_at IS NOT NULL
				FOR UPDATE`;
			if (locked.length === 0) {
				return null;
			}
			const found = await readCaseImageKeys(tx, [caseId]);
			await tx.assuranceCase.delete({
				where: { id: caseId },
			});
			return { keys: found.get(caseId) };
		});

		if (!outcome) {
			return {
				error: "Case must be in trash before it can be permanently deleted",
			};
		}
		const { keys } = outcome;
		if (keys) {
			await deleteCaseImageFiles(caseId, keys);
		}

		return { data: true };
	} catch (error) {
		log.error("Failed to purge case", { error });
		return { error: "Failed to purge case" };
	}
}

/**
 * Purges all expired cases from trash (cases older than retention period).
 * Protected by CRON_SECRET - for use by scheduled jobs only.
 */
export async function purgeExpiredCases(
	authToken: string | null
): ServiceResult<PurgeResult> {
	const auth = requireCronSecret(authToken);
	if (!auth.authorised) {
		return { error: auth.error };
	}

	try {
		const cutoffDate = new Date();
		cutoffDate.setDate(cutoffDate.getDate() - TRASH_RETENTION_DAYS);

		const expired = await prisma.assuranceCase.findMany({
			where: { deletedAt: { not: null, lt: cutoffDate } },
			select: { id: true },
		});
		const keysByCase = await readCaseImageKeys(
			prisma,
			expired.map((c) => c.id)
		);

		// One case at a time, re-checking the Trash condition in the delete
		// itself: a case restored since the read matches nothing, so it keeps
		// both its row and its files.
		let purgedCount = 0;
		for (const { id } of expired) {
			const result = await prisma.assuranceCase.deleteMany({
				where: { id, deletedAt: { not: null, lt: cutoffDate } },
			});
			if (result.count !== 1) {
				continue;
			}
			purgedCount += 1;
			const keys = keysByCase.get(id);
			if (keys) {
				await deleteCaseImageFiles(id, keys);
			}
		}

		log.info("Purged expired cases from trash", { count: purgedCount });

		return {
			data: {
				purgedCount,
				cutoffDate: cutoffDate.toISOString(),
			},
		};
	} catch (error) {
		log.error("Failed to purge expired cases", { error });
		return { error: "Failed to purge trash" };
	}
}

/**
 * Lists the caller's own archived Discover copies — the "Archived on
 * Discover" section on the Trash page. Includes copies whose case is still
 * in Trash and copies whose case has since been permanently deleted
 * (`assuranceCaseId` cleared by the relaxed FK); both are handled
 * identically here, since `archivedOwnerId` alone determines who may
 * remove one. `archivedAt: { not: null }` is redundant with `archivedOwnerId`
 * ever being set — every archived row has both — but keeping it in the
 * `where` clause is what lets `archivedAt` come back non-null without a
 * cast.
 */
export async function listArchivedCopies(
	userId: string
): ServiceResult<ArchivedCopyResponse[]> {
	try {
		const rows = await prisma.publishedAssuranceCase.findMany({
			where: { archivedOwnerId: userId, archivedAt: { not: null } },
			select: { id: true, title: true, slug: true, archivedAt: true },
			orderBy: { archivedAt: "desc" },
		});

		return {
			data: rows.map((row) => {
				// The `where` clause guarantees this at the database level; Prisma's
				// generated type doesn't carry that guarantee through to `select`,
				// so this is a runtime narrowing check, not a cast.
				if (!row.archivedAt) {
					throw new Error(
						`listArchivedCopies: row ${row.id} matched archivedAt: { not: null } but came back null`
					);
				}
				return {
					id: row.id,
					title: row.title,
					slug: row.slug,
					archivedAt: row.archivedAt.toISOString(),
				};
			}),
		};
	} catch (error) {
		log.error("Failed to list archived copies", { error });
		return { error: "Failed to fetch archived copies" };
	}
}

/** Thrown inside `removeArchivedCopy`'s transaction when the copy is not there to remove, so that anything the transaction wrote is rolled back. */
class ArchivedCopyNotFoundError extends Error {}

/**
 * Removes one of the caller's own archived Discover copies — the author
 * can take an archived copy down at any time, including after the case
 * itself is permanently deleted. Deletes the row only when
 * `archivedOwnerId` matches the caller — a missing id and someone else's
 * copy return the identical error, so the response cannot be used to
 * enumerate other users' archived copies. When the source case still
 * exists (still in Trash), its publish fields are reset to draft, matching
 * what removing the copy at trash time would have done — so restoring it
 * afterwards gives a draft.
 *
 * The case row is written before the copy is deleted, as in every other
 * transaction that writes both, so a restore or a permanent delete of the
 * case can never wait on this transaction's lock on the copy while this one
 * waits on theirs for the case. A removal that finds the copy gone by then (a
 * restore un-archived it first) rolls back, leaving the case as it was.
 */
export async function removeArchivedCopy(
	userId: string,
	publishedId: string
): ServiceResult {
	try {
		const removedKey = await prisma.$transaction(async (tx) => {
			const row = await tx.publishedAssuranceCase.findFirst({
				where: {
					id: publishedId,
					archivedOwnerId: userId,
					archivedAt: { not: null },
				},
				select: { assuranceCaseId: true, content: true },
			});
			if (!row) {
				throw new ArchivedCopyNotFoundError();
			}

			if (row.assuranceCaseId) {
				await tx.assuranceCase.updateMany({
					where: { id: row.assuranceCaseId },
					data: DRAFT_PUBLISH_FIELDS,
				});
			}

			// Re-checks the same guard at delete time, closing the race against a
			// concurrent restore: if the copy was un-archived between the read
			// above and this delete, `count` comes back 0, the case-row update
			// above is rolled back, and the (now live) copy is left untouched.
			const deleted = await tx.publishedAssuranceCase.deleteMany({
				where: {
					id: publishedId,
					archivedOwnerId: userId,
					archivedAt: { not: null },
				},
			});
			if (deleted.count === 0) {
				throw new ArchivedCopyNotFoundError();
			}
			return extractPublishedImageKey(row.content);
		});

		if (removedKey) {
			await deleteMediaKeys([removedKey]);
		}

		return { data: true };
	} catch (error) {
		if (error instanceof ArchivedCopyNotFoundError) {
			return { error: "Archived copy not found" };
		}
		log.error("Failed to remove archived copy", { error });
		return { error: "Failed to remove archived copy" };
	}
}
