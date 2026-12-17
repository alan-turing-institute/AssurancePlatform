import { JSON_BODY_LIMITS, parseJsonBody } from "@/lib/api-request";
import {
	apiError,
	apiErrorFromUnknown,
	apiSuccess,
	requireAuthSession,
	serviceErrorToAppError,
} from "@/lib/api-response";
import type { ElementChange } from "@/lib/case/tree-diff";
import { AppError } from "@/lib/errors";
import { batchUpdateRequestSchema } from "@/lib/schemas/batch-update";
import {
	applyBatchUpdate,
	type BatchUpdateOptions,
} from "@/lib/services/case-batch-update-service";
import { emitSSEEvent } from "@/lib/services/sse-connection-manager";

/**
 * Apply batch updates to case elements
 *
 * @description Applies multiple element changes (create, update, delete) atomically. Used by the JSON editor to sync changes back to the database. The goal rules hold for the goals as the batch leaves them: a goal defeater (counter-goal) has a parent, the top goal has none, and a case has one ordinary goal. The element rules of the single-element routes hold too: a new element's type fits its parent, only counter-goals hang from evidence, the old element types cannot be created, and a filled-in field belongs to the element's type. Moves that would put an element beneath itself, directly or through other moves in the same batch, answer 400 and change nothing. `inSandbox` cannot be changed in a batch: a new element must have it false and an update must leave it as stored; otherwise 400. Use the detach and attach routes. A null `parentId` on an update answers 400 for anything but a goal. A delete marks the element, and the live elements beneath it, as deleted, as the diagram's delete does, so comments and other attached data stay with them. A create whose id belongs to an element of this case marked as deleted writes that element again instead of adding a new one: the marks are cleared and every field of the create is written, a field the create leaves out becoming empty, while the web addresses, the cited element (unless the referenced case changes), the pattern markers and the creator stay as stored. An element marked as deleted does not count as existing for an update, a parent, a challenge target or an evidence link unless the same batch brings it back. A status or referenced case that equals what such an element already holds is not a new declaration, and one that no longer equals it when the batch is applied answers 409. An element cannot be brought back as another type: that answers 400 naming the element, and its type cannot change. A create whose id is already used by a live element, in this case or another, answers 409 with the same words (`The id <id> is already in use`) and writes nothing. When a batch deletes an element and puts one of its named context entries on another element, the deleted element keeps its other entries and loses that one; writing the element again restores it. `defeatsElementId` may be null on an update, which clears the target.
 *
 * @pathParam id - Case ID (UUID)
 * @body { changes: ElementChange[], expectedVersion?: string }
 * @response 200 - Success with summary of changes
 * @response 400 - Validation error (including a goal defeater without a parent, an element changed more than once, an element moved beneath itself, an element brought back as another type, a changed `inSandbox`, and anything but a counter-goal placed beneath evidence)
 * @response 401 - Unauthorised
 * @response 403 - Permission denied
 * @response 409 - Conflict (case was modified, or a create's id is already in use)
 * @response 422 - The batch would leave the case with a second ordinary goal
 * @response 413 - Payload too large
 * @add 409,422
 * @auth SessionAuth
 * @tag Elements
 */
export async function POST(
	request: Request,
	{ params }: { params: Promise<{ id: string }> }
) {
	try {
		const session = await requireAuthSession();
		const { id: caseId } = await params;

		const { changes, expectedVersion } = await parseJsonBody(
			request,
			batchUpdateRequestSchema,
			{ maxBytes: JSON_BODY_LIMITS.batchUpdate }
		);

		// Apply the batch update
		const options: BatchUpdateOptions = {};
		if (expectedVersion) {
			options.expectedVersion = expectedVersion;
		}

		const result = await applyBatchUpdate(
			session.userId,
			caseId,
			changes as ElementChange[],
			options
		);

		if ("error" in result) {
			if (result.conflictDetected) {
				return apiError(
					new AppError({ code: "CONFLICT", message: result.error })
				);
			}
			return apiError(serviceErrorToAppError(result.error));
		}

		// Emit SSE event for real-time updates
		const username = session.username ?? session.email ?? "Someone";
		emitSSEEvent("case:updated", caseId, {
			summary: result.data.summary,
			username,
			source: "json-editor",
			userId: session.userId,
		});

		return apiSuccess({
			success: true,
			summary: result.data.summary,
		});
	} catch (error) {
		return apiErrorFromUnknown(error);
	}
}
