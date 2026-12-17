import { Client } from "pg";
import { describe, expect, it, vi } from "vitest";
import type { ElementChange } from "@/lib/case/tree-diff";
import prisma from "@/lib/prisma";
import {
	expectError,
	expectSameError,
	expectSuccess,
} from "../utils/assertion-helpers";
import {
	createTestCase,
	createTestElement,
	createTestIntegrationWithSystemUser,
	createTestPermission,
	createTestUser,
} from "../utils/prisma-factories";

/**
 * Counts SQL statements by spying on `pg`'s `Client.prototype.query` — the
 * seam BELOW Prisma's driver adapter that BOTH the plain `prisma` client
 * and every `tx.`-scoped call inside `prisma.$transaction(async (tx) =>
 * ...)` funnel through (confirmed by reading `@prisma/adapter-pg`: a
 * one-off `prisma.x()` call runs `pool.query()`, which itself checks out a
 * client and calls `client.query()`; a `$transaction` callback's `tx.x()`
 * calls run directly on the checked-out client via the same `.query()`
 * method). A spy on Prisma's own model methods, or on `prisma.$on("query")`,
 * only ever sees queries against the top-level client — per the Prisma
 * interactive-tx gotcha (see repo notes), it never fires for queries run
 * through `tx`, which is exactly the surface most of this commit's batching
 * (fetchLevelInfo, applyUpdates, applyCreates) targets. Spying at the `pg`
 * level instead observes every physical SQL statement regardless of which
 * Prisma client object issued it — `vi.spyOn` without a mock implementation
 * calls through to the real driver, so the query still runs normally.
 */
function spyOnSql() {
	return vi.spyOn(Client.prototype, "query");
}

/** Extracts the SQL text of every call recorded by `spyOnSql()`. */
function sqlTextsFrom(spy: ReturnType<typeof spyOnSql>): string[] {
	return spy.mock.calls
		.map((call) => call[0])
		.map((arg) =>
			typeof arg === "string"
				? arg
				: (arg as { text?: string } | undefined)?.text
		)
		.filter((text): text is string => Boolean(text));
}

/**
 * SSE broadcasts are fire-and-forget in-process operations with no external I/O.
 * Mock to prevent test blocking on real SSE setup — not to avoid real DB testing.
 */
vi.mock("@/lib/services/sse-connection-manager", () => ({
	emitSSEEvent: vi.fn(),
	sseConnectionManager: { broadcast: vi.fn() },
}));

const ASSERTION_STATUS_PERMISSION_DENIED_PATTERN =
	/Permission denied.*assertionStatus/;
const AS_CITED_PATTERN = /AS_CITED/;

// ============================================
// applyBatchUpdate
// ============================================

describe("applyBatchUpdate", () => {
	it("creates elements via a batch update", async () => {
		const user = await createTestUser();
		const testCase = await createTestCase(user.id);

		const { applyBatchUpdate } = await import(
			"@/lib/services/case-batch-update-service"
		);

		const newId = `element-create-${Date.now()}`;
		const changes: ElementChange[] = [
			{
				type: "create",
				elementId: newId,
				parentId: null,
				data: {
					id: newId,
					type: "GOAL",
					name: "G1",
					description: "A goal created via batch",
					inSandbox: false,
					role: "TOP_LEVEL",
				},
			},
		];

		const data = expectSuccess(
			await applyBatchUpdate(user.id, testCase.id, changes)
		);
		expect(data.summary.created).toBe(1);
		expect(data.summary.updated).toBe(0);
		expect(data.summary.deleted).toBe(0);

		const created = await prisma.assuranceElement.findUnique({
			where: { id: newId },
		});
		expect(created).not.toBeNull();
		expect(created?.name).toBe("G1");
	});

	it("updates elements via a batch update", async () => {
		const user = await createTestUser();
		const testCase = await createTestCase(user.id);
		const element = await createTestElement(testCase.id, user.id, {
			elementType: "GOAL",
			name: "Original Name",
			description: "Original description",
		});

		const { applyBatchUpdate } = await import(
			"@/lib/services/case-batch-update-service"
		);

		const changes: ElementChange[] = [
			{
				type: "update",
				elementId: element.id,
				data: { name: "G2" },
			},
		];

		const data = expectSuccess(
			await applyBatchUpdate(user.id, testCase.id, changes)
		);
		expect(data.summary.updated).toBe(1);

		const updated = await prisma.assuranceElement.findUnique({
			where: { id: element.id },
		});
		expect(updated?.name).toBe("G2");
	});

	it("deletes elements via a batch update", async () => {
		const user = await createTestUser();
		const testCase = await createTestCase(user.id);
		const element = await createTestElement(testCase.id, user.id, {
			elementType: "GOAL",
			name: "To Be Deleted",
			description: "Will be removed",
		});

		const { applyBatchUpdate } = await import(
			"@/lib/services/case-batch-update-service"
		);

		const changes: ElementChange[] = [
			{
				type: "delete",
				elementId: element.id,
			},
		];

		const data = expectSuccess(
			await applyBatchUpdate(user.id, testCase.id, changes)
		);
		expect(data.summary.deleted).toBe(1);

		const found = await prisma.assuranceElement.findUnique({
			where: { id: element.id },
		});
		expect(found?.deletedAt).not.toBeNull();
	});

	it("handles a mixed batch of create, update, and delete in a single call", async () => {
		const user = await createTestUser();
		const testCase = await createTestCase(user.id);

		// Existing element to update
		const toUpdate = await createTestElement(testCase.id, user.id, {
			elementType: "GOAL",
			name: "Update Me",
			description: "Will be updated",
		});

		// Existing element to delete
		const toDelete = await createTestElement(testCase.id, user.id, {
			elementType: "STRATEGY",
			name: "Delete Me",
			description: "Will be removed",
			parentId: toUpdate.id,
		});

		const newId = `element-mixed-${Date.now()}`;

		const { applyBatchUpdate } = await import(
			"@/lib/services/case-batch-update-service"
		);

		const changes: ElementChange[] = [
			{
				type: "create",
				elementId: newId,
				parentId: toUpdate.id,
				data: {
					id: newId,
					type: "GOAL",
					name: "CG1",
					description: "Created in mixed batch",
					inSandbox: false,
					isDefeater: true,
				},
			},
			{
				type: "update",
				elementId: toUpdate.id,
				data: { name: "G2" },
			},
			{
				type: "delete",
				elementId: toDelete.id,
			},
		];

		const data = expectSuccess(
			await applyBatchUpdate(user.id, testCase.id, changes)
		);
		expect(data.summary.created).toBe(1);
		expect(data.summary.updated).toBe(1);
		expect(data.summary.deleted).toBe(1);

		// Verify DB state
		const created = await prisma.assuranceElement.findUnique({
			where: { id: newId },
		});
		expect(created?.name).toBe("CG1");

		const updated = await prisma.assuranceElement.findUnique({
			where: { id: toUpdate.id },
		});
		expect(updated?.name).toBe("G2");

		const deleted = await prisma.assuranceElement.findUnique({
			where: { id: toDelete.id },
		});
		expect(deleted?.deletedAt).not.toBeNull();
	});

	it("returns a permission denied error when user has no EDIT access", async () => {
		const owner = await createTestUser();
		const stranger = await createTestUser();
		const testCase = await createTestCase(owner.id);

		const { applyBatchUpdate } = await import(
			"@/lib/services/case-batch-update-service"
		);

		expectError(
			await applyBatchUpdate(stranger.id, testCase.id, []),
			"Permission denied"
		);
	});

	it("returns a permission denied error for a user with only VIEW access", async () => {
		const owner = await createTestUser();
		const viewer = await createTestUser();
		const testCase = await createTestCase(owner.id);
		await createTestPermission(testCase.id, viewer.id, owner.id, "VIEW");

		const { applyBatchUpdate } = await import(
			"@/lib/services/case-batch-update-service"
		);

		expectError(
			await applyBatchUpdate(viewer.id, testCase.id, []),
			"Permission denied"
		);
	});

	it("returns a permission denied error for a non-existent case", async () => {
		const user = await createTestUser();

		const { applyBatchUpdate } = await import(
			"@/lib/services/case-batch-update-service"
		);

		// Same error as no-permission — prevents enumeration
		expectError(
			await applyBatchUpdate(user.id, "non-existent-case-id", []),
			"Permission denied"
		);
	});

	it("returns same error for not-found and no-access (anti-enumeration)", async () => {
		const owner = await createTestUser();
		const otherUser = await createTestUser();
		const testCase = await createTestCase(owner.id);

		const { applyBatchUpdate } = await import(
			"@/lib/services/case-batch-update-service"
		);

		const changes: ElementChange[] = [];

		const notFoundResult = await applyBatchUpdate(
			otherUser.id,
			"00000000-0000-0000-0000-000000000000",
			changes
		);
		const noAccessResult = await applyBatchUpdate(
			otherUser.id,
			testCase.id,
			changes
		);

		expectSameError(notFoundResult, noAccessResult);
	});

	it("detects a conflict when expectedVersion does not match", async () => {
		const user = await createTestUser();
		const testCase = await createTestCase(user.id);

		const { applyBatchUpdate } = await import(
			"@/lib/services/case-batch-update-service"
		);

		// Use a stale timestamp that will not match the actual updatedAt
		const staleVersion = new Date(0).toISOString();
		const result = await applyBatchUpdate(user.id, testCase.id, [], {
			expectedVersion: staleVersion,
		});

		expectError(result, "Case has been modified by another user");
		expect("conflictDetected" in result && result.conflictDetected).toBe(true);
	});

	it("succeeds when expectedVersion matches the actual case version", async () => {
		const user = await createTestUser();
		const testCase = await createTestCase(user.id);

		// Fetch the real updatedAt to use as expected version
		const fresh = await prisma.assuranceCase.findUnique({
			where: { id: testCase.id },
			select: { updatedAt: true },
		});
		const expectedVersion = fresh?.updatedAt.toISOString();

		const { applyBatchUpdate } = await import(
			"@/lib/services/case-batch-update-service"
		);

		expectSuccess(
			await applyBatchUpdate(user.id, testCase.id, [], {
				expectedVersion,
			})
		);
	});

	it("succeeds with an empty changes array (no-op)", async () => {
		const user = await createTestUser();
		const testCase = await createTestCase(user.id);

		const { applyBatchUpdate } = await import(
			"@/lib/services/case-batch-update-service"
		);

		const data = expectSuccess(
			await applyBatchUpdate(user.id, testCase.id, [])
		);
		expect(data.summary.created).toBe(0);
		expect(data.summary.updated).toBe(0);
		expect(data.summary.deleted).toBe(0);
	});

	it("links evidence to a claim via a batch update", async () => {
		const user = await createTestUser();
		const testCase = await createTestCase(user.id);

		// Create a property claim to link evidence to
		const claim = await createTestElement(testCase.id, user.id, {
			elementType: "PROPERTY_CLAIM",
			name: "A Claim",
			description: "Something to link evidence to",
		});

		// Create an evidence element (no parent — uses evidence_links)
		const evidence = await createTestElement(testCase.id, user.id, {
			elementType: "EVIDENCE",
			name: "Some Evidence",
			description: "Supporting evidence",
		});

		const { applyBatchUpdate } = await import(
			"@/lib/services/case-batch-update-service"
		);

		const changes: ElementChange[] = [
			{
				type: "link_evidence",
				evidenceId: evidence.id,
				claimId: claim.id,
			},
		];

		expectSuccess(await applyBatchUpdate(user.id, testCase.id, changes));

		const link = await prisma.evidenceLink.findFirst({
			where: { evidenceId: evidence.id, claimId: claim.id },
		});
		expect(link).not.toBeNull();
	});

	it("is atomic — if one operation fails, all are rolled back", async () => {
		const user = await createTestUser();
		const testCase = await createTestCase(user.id);

		// Create an element to update (this operation will succeed)
		const element = await createTestElement(testCase.id, user.id, {
			elementType: "GOAL",
			name: "Should Remain Unchanged",
			description: "This update should be rolled back",
		});

		const { applyBatchUpdate } = await import(
			"@/lib/services/case-batch-update-service"
		);

		const changes: ElementChange[] = [
			// Valid update
			{
				type: "update",
				elementId: element.id,
				data: { name: "G2" },
			},
			// Delete a non-existent element — this will throw inside the transaction
			{
				type: "delete",
				elementId: "does-not-exist-at-all",
			},
		];

		// The batch should fail
		expectError(await applyBatchUpdate(user.id, testCase.id, changes));

		// The update should have been rolled back
		const unchanged = await prisma.assuranceElement.findUnique({
			where: { id: element.id },
		});
		expect(unchanged?.name).toBe("Should Remain Unchanged");
	});

	/**
	 * ADR 0004 D3: the batch/JSON-editor path now carries assertionStatus
	 * end-to-end (tree-diff.ts, case-batch-update-service.ts), enforcing the
	 * same write rule as the single-element route via element-service.ts's
	 * shared enforceAssertionStatusRules. Supersedes the former "PINS" test
	 * that documented this surface as deliberately unwired (see
	 * "TEA — assertionStatus surface completion (batch, undo-redo, UI)").
	 */
	describe("assertionStatus", () => {
		it("sets assertionStatus via a batch update and persists it", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const element = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
				name: "Batch Target",
				description: "Original description",
			});
			expect(element.assertionStatus).toBeNull();

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const changes: ElementChange[] = [
				{
					type: "update",
					elementId: element.id,
					data: {
						name: "G2",
						assertionStatus: "DEFEATED",
					},
				},
			];

			const data = expectSuccess(
				await applyBatchUpdate(user.id, testCase.id, changes)
			);
			expect(data.summary.updated).toBe(1);

			const afterBatch = await prisma.assuranceElement.findUnique({
				where: { id: element.id },
			});
			expect(afterBatch?.name).toBe("G2");
			expect(afterBatch?.assertionStatus).toBe("DEFEATED");
		});

		it("leaves a previously-stored assertionStatus untouched when the field is absent from a partial update", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const element = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
				name: "Batch Target",
				description: "Original description",
				assertionStatus: "ASSUMED",
			});
			expect(element.assertionStatus).toBe("ASSUMED");

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			// data carries no assertionStatus key at all (not even null) —
			// a partial update that only touches name.
			const changes: ElementChange[] = [
				{
					type: "update",
					elementId: element.id,
					data: { name: "G2" },
				},
			];

			const data = expectSuccess(
				await applyBatchUpdate(user.id, testCase.id, changes)
			);
			expect(data.summary.updated).toBe(1);

			const afterBatch = await prisma.assuranceElement.findUnique({
				where: { id: element.id },
			});
			expect(afterBatch?.name).toBe("G2");
			// The stored value survives the omission — omission must never
			// be conflated with an explicit clear (null).
			expect(afterBatch?.assertionStatus).toBe("ASSUMED");
		});

		it("explicitly clears a previously-stored assertionStatus when the field is set to null", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const element = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
				name: "Batch Target",
				description: "Original description",
				assertionStatus: "ASSUMED",
			});
			expect(element.assertionStatus).toBe("ASSUMED");

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const changes: ElementChange[] = [
				{
					type: "update",
					elementId: element.id,
					data: { assertionStatus: null },
				},
			];

			expectSuccess(await applyBatchUpdate(user.id, testCase.id, changes));

			const afterBatch = await prisma.assuranceElement.findUnique({
				where: { id: element.id },
			});
			expect(afterBatch?.assertionStatus).toBeNull();
		});

		it("rejects a system/machine principal batch-setting assertionStatus", async () => {
			const owner = await createTestUser();
			const { systemUser } = await createTestIntegrationWithSystemUser(
				owner.id
			);
			const testCase = await createTestCase(owner.id);
			// Genuine EDIT grant, same as grantIntegrationCaseAccess in production.
			await createTestPermission(testCase.id, systemUser.id, owner.id, "EDIT");
			const element = await createTestElement(testCase.id, owner.id, {
				elementType: "GOAL",
				name: "Batch Target",
			});

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const changes: ElementChange[] = [
				{
					type: "update",
					elementId: element.id,
					data: { assertionStatus: "DEFEATED" },
				},
			];

			expectError(
				await applyBatchUpdate(systemUser.id, testCase.id, changes),
				ASSERTION_STATUS_PERMISSION_DENIED_PATTERN
			);

			const afterBatch = await prisma.assuranceElement.findUnique({
				where: { id: element.id },
			});
			expect(afterBatch?.assertionStatus).toBeNull();
		});

		it("rejects a hand-declared AS_CITED via a batch update", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const element = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
				name: "Batch Target",
			});

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const changes: ElementChange[] = [
				{
					type: "update",
					elementId: element.id,
					data: { assertionStatus: "AS_CITED" },
				},
			];

			expectError(
				await applyBatchUpdate(user.id, testCase.id, changes),
				AS_CITED_PATTERN
			);

			const afterBatch = await prisma.assuranceElement.findUnique({
				where: { id: element.id },
			});
			expect(afterBatch?.assertionStatus).toBeNull();
		});

		it("rejects a system/machine principal batch-creating an element with assertionStatus", async () => {
			const owner = await createTestUser();
			const { systemUser } = await createTestIntegrationWithSystemUser(
				owner.id
			);
			const testCase = await createTestCase(owner.id);
			await createTestPermission(testCase.id, systemUser.id, owner.id, "EDIT");

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const newId = `element-assertion-status-create-${Date.now()}`;
			const changes: ElementChange[] = [
				{
					type: "create",
					elementId: newId,
					parentId: null,
					data: {
						id: newId,
						type: "GOAL",
						name: "Machine-Created Goal",
						description: "Created by a system user",
						inSandbox: false,
						role: "TOP_LEVEL",
						assertionStatus: "ASSUMED",
					},
				},
			];

			expectError(
				await applyBatchUpdate(systemUser.id, testCase.id, changes),
				ASSERTION_STATUS_PERMISSION_DENIED_PATTERN
			);

			const created = await prisma.assuranceElement.findUnique({
				where: { id: newId },
			});
			expect(created).toBeNull();
		});
	});

	/**
	 * ADR 0004 D5 review fix item 2 — D3-pattern negative test (same lesson
	 * as api-elements-cited-element-id.test.ts's header comment: hand-
	 * maintained field allowlists silently drop unforwarded fields, so a
	 * malicious/careless payload can't smuggle a field through by riding
	 * along with a legitimate change). `UpdateElementData`
	 * (lib/case/tree-diff.ts) and `buildUpdateData`'s field allowlist
	 * (case-batch-update-service.ts) do not include citedElementId, so it is
	 * silently dropped here even though the object smuggling it is well-
	 * typed enough to pass a loose caller. No production change accompanies
	 * this test — it pins existing (correct) behaviour.
	 */
	it("ignores a smuggled citedElementId in a batch update, applying only the allowlisted change", async () => {
		const user = await createTestUser();
		const testCase = await createTestCase(user.id);
		const awayCase = await createTestCase(user.id);
		const originalCitedGoal = await createTestElement(awayCase.id, user.id, {
			elementType: "GOAL",
			name: "Original Cited Goal",
		});
		const smuggledCitedGoal = await createTestElement(awayCase.id, user.id, {
			elementType: "GOAL",
			name: "Smuggled Cited Goal",
		});
		const awayGoal = await createTestElement(testCase.id, user.id, {
			elementType: "AWAY_GOAL",
			name: "Original Name",
			moduleReferenceId: awayCase.id,
			citedElementId: originalCitedGoal.id,
		});

		const { applyBatchUpdate } = await import(
			"@/lib/services/case-batch-update-service"
		);

		// citedElementId is not part of UpdateElementData — smuggled here via
		// an `as` cast to simulate a caller that bypasses the type system
		// (e.g. a hand-built JSON payload to the batch API route).
		const changes = [
			{
				type: "update",
				elementId: awayGoal.id,
				data: {
					name: "AG1",
					citedElementId: smuggledCitedGoal.id,
				},
			},
		] as unknown as ElementChange[];

		expectSuccess(await applyBatchUpdate(user.id, testCase.id, changes));

		const updated = await prisma.assuranceElement.findUnique({
			where: { id: awayGoal.id },
		});
		// Allowlisted change applied.
		expect(updated?.name).toBe("AG1");
		// Smuggled field had no effect — original citation is untouched.
		expect(updated?.citedElementId).toBe(originalCitedGoal.id);
	});

	/**
	 * TEA — Citation integrity is unchecked on the batch-update and import
	 * write paths (2026-09-16): this batch path can't write citedElementId
	 * (see the smuggling test above), so changing moduleReferenceId ALONE
	 * used to leave an existing citedElementId pointing at the OLD case,
	 * unvalidated. Mirrors api-elements-cited-element-id.test.ts's "rejects
	 * moduleReferenceId-only changing away from the case the EXISTING
	 * citedElementId belongs to (review round 2)" for the single-element
	 * route — same rule, same error shape, batch path.
	 */
	it("rejects a batch update that changes moduleReferenceId away from the case an existing citedElementId belongs to", async () => {
		const user = await createTestUser();
		const testCase = await createTestCase(user.id);
		const caseA = await createTestCase(user.id);
		const caseB = await createTestCase(user.id);
		const goalInA = await createTestElement(caseA.id, user.id, {
			elementType: "GOAL",
			name: "Goal In A",
		});
		const awayGoal = await createTestElement(testCase.id, user.id, {
			elementType: "AWAY_GOAL",
			name: "AG1",
			moduleReferenceId: caseA.id,
			citedElementId: goalInA.id,
		});

		const { applyBatchUpdate } = await import(
			"@/lib/services/case-batch-update-service"
		);

		const changes: ElementChange[] = [
			{
				type: "update",
				elementId: awayGoal.id,
				data: { moduleReferenceId: caseB.id },
			},
		];

		expectError(
			await applyBatchUpdate(user.id, testCase.id, changes),
			"citedElementId must reference an existing element"
		);

		// Rejected outright — nothing was written.
		const inDb = await prisma.assuranceElement.findUnique({
			where: { id: awayGoal.id },
		});
		expect(inDb?.moduleReferenceId).toBe(caseA.id);
		expect(inDb?.citedElementId).toBe(goalInA.id);
	});

	/**
	 * Same-case sanity check for the guard above: a moduleReferenceId change
	 * that still points at the case the existing citedElementId belongs to
	 * (a no-op re-send, or a change TO the same case) is not rejected.
	 */
	it("accepts a batch update that changes moduleReferenceId to the SAME case an existing citedElementId already belongs to", async () => {
		const user = await createTestUser();
		const testCase = await createTestCase(user.id);
		const caseA = await createTestCase(user.id);
		const goalInA = await createTestElement(caseA.id, user.id, {
			elementType: "GOAL",
			name: "Goal In A",
		});
		const awayGoal = await createTestElement(testCase.id, user.id, {
			elementType: "AWAY_GOAL",
			name: "AG1",
			moduleReferenceId: caseA.id,
			citedElementId: goalInA.id,
		});

		const { applyBatchUpdate } = await import(
			"@/lib/services/case-batch-update-service"
		);

		const changes: ElementChange[] = [
			{
				type: "update",
				elementId: awayGoal.id,
				data: { moduleReferenceId: caseA.id },
			},
		];

		expectSuccess(await applyBatchUpdate(user.id, testCase.id, changes));

		const inDb = await prisma.assuranceElement.findUnique({
			where: { id: awayGoal.id },
		});
		expect(inDb?.moduleReferenceId).toBe(caseA.id);
		expect(inDb?.citedElementId).toBe(goalInA.id);
	});

	/**
	 * perf/n-plus-one-batching (2026-08-25): validateUpdateParents now runs a
	 * single shared multi-root BFS (getDescendantIdsForRoots) for every
	 * update in a batch that moves an element, instead of one
	 * getDescendantIds walk per update. No prior test exercised the circular-
	 * reference check at all — these pin both the correctness (same error,
	 * same conditions as the old per-update walk) and the query-count shape
	 * of the new shared sweep.
	 */
	describe("circular-reference validation (validateUpdateParents)", () => {
		it("rejects moving an element to be its own parent", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const element = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
			});

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const changes: ElementChange[] = [
				{
					type: "update",
					elementId: element.id,
					data: { parentId: element.id },
				},
			];

			expectError(
				await applyBatchUpdate(user.id, testCase.id, changes),
				`Circular reference detected when moving element ${element.id}`
			);
		});

		it("rejects moving an element under its own descendant", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const root = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
			});
			const child = await createTestElement(testCase.id, user.id, {
				elementType: "STRATEGY",
				parentId: root.id,
			});
			const grandchild = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				parentId: child.id,
			});

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const changes: ElementChange[] = [
				{
					type: "update",
					elementId: root.id,
					data: { parentId: grandchild.id },
				},
			];

			expectError(
				await applyBatchUpdate(user.id, testCase.id, changes),
				`Circular reference detected when moving element ${root.id}`
			);

			// Rejected — the move must not have been applied.
			const unchanged = await prisma.assuranceElement.findUnique({
				where: { id: root.id },
			});
			expect(unchanged?.parentId).toBeNull();
		});

		describe("loops the pre-batch check cannot see", () => {
			const LOOP_TIMEOUT = 10_000;

			async function expectLoopRefused(
				userId: string,
				caseId: string,
				changes: ElementChange[],
				refusedId: string,
				unchanged: Record<string, string | null>
			) {
				const { applyBatchUpdate } = await import(
					"@/lib/services/case-batch-update-service"
				);
				expectError(
					await applyBatchUpdate(userId, caseId, changes),
					`Circular reference detected when moving element ${refusedId}`
				);
				for (const [id, parentId] of Object.entries(unchanged)) {
					const row = await prisma.assuranceElement.findUnique({
						where: { id },
					});
					// biome-ignore lint/suspicious/noMisplacedAssertion: Called from within test blocks
					expect(row?.parentId).toBe(parentId);
				}
			}

			const move = (elementId: string, parentId: string): ElementChange => ({
				type: "update",
				elementId,
				data: { parentId },
			});

			it(
				"refuses two strategies moved under each other",
				async () => {
					const user = await createTestUser();
					const testCase = await createTestCase(user.id);
					const goal = await createTestElement(testCase.id, user.id, {
						elementType: "GOAL",
					});
					const s1 = await createTestElement(testCase.id, user.id, {
						elementType: "STRATEGY",
						parentId: goal.id,
					});
					const s2 = await createTestElement(testCase.id, user.id, {
						elementType: "STRATEGY",
						parentId: goal.id,
					});

					await expectLoopRefused(
						user.id,
						testCase.id,
						[move(s1.id, s2.id), move(s2.id, s1.id)],
						s1.id,
						{ [s1.id]: goal.id, [s2.id]: goal.id }
					);
				},
				LOOP_TIMEOUT
			);

			it(
				"refuses a claim and a strategy moved under each other",
				async () => {
					const user = await createTestUser();
					const testCase = await createTestCase(user.id);
					const goal = await createTestElement(testCase.id, user.id, {
						elementType: "GOAL",
					});
					const strategy = await createTestElement(testCase.id, user.id, {
						elementType: "STRATEGY",
						parentId: goal.id,
					});
					const claim = await createTestElement(testCase.id, user.id, {
						elementType: "PROPERTY_CLAIM",
						parentId: goal.id,
					});

					await expectLoopRefused(
						user.id,
						testCase.id,
						[move(strategy.id, claim.id), move(claim.id, strategy.id)],
						strategy.id,
						{ [strategy.id]: goal.id, [claim.id]: goal.id }
					);
				},
				LOOP_TIMEOUT
			);

			it(
				"refuses two counter-goals on one claim moved under each other",
				async () => {
					const user = await createTestUser();
					const testCase = await createTestCase(user.id);
					const goal = await createTestElement(testCase.id, user.id, {
						elementType: "GOAL",
					});
					const claim = await createTestElement(testCase.id, user.id, {
						elementType: "PROPERTY_CLAIM",
						parentId: goal.id,
					});
					const cg1 = await createTestElement(testCase.id, user.id, {
						elementType: "GOAL",
						isDefeater: true,
						parentId: claim.id,
					});
					const cg2 = await createTestElement(testCase.id, user.id, {
						elementType: "GOAL",
						isDefeater: true,
						parentId: claim.id,
					});

					await expectLoopRefused(
						user.id,
						testCase.id,
						[move(cg1.id, cg2.id), move(cg2.id, cg1.id)],
						cg1.id,
						{ [cg1.id]: claim.id, [cg2.id]: claim.id }
					);
				},
				LOOP_TIMEOUT
			);

			it(
				"refuses a ring that runs through an edge the batch did not change",
				async () => {
					const user = await createTestUser();
					const testCase = await createTestCase(user.id);
					const goal = await createTestElement(testCase.id, user.id, {
						elementType: "GOAL",
					});
					const s1 = await createTestElement(testCase.id, user.id, {
						elementType: "STRATEGY",
						parentId: goal.id,
					});
					const p1 = await createTestElement(testCase.id, user.id, {
						elementType: "PROPERTY_CLAIM",
						parentId: s1.id,
					});
					const s2 = await createTestElement(testCase.id, user.id, {
						elementType: "STRATEGY",
						parentId: goal.id,
					});

					await expectLoopRefused(
						user.id,
						testCase.id,
						[move(s2.id, p1.id), move(s1.id, s2.id)],
						s2.id,
						{ [s1.id]: goal.id, [s2.id]: goal.id, [p1.id]: s1.id }
					);
				},
				LOOP_TIMEOUT
			);

			it(
				"refuses an existing claim moved under a claim created beneath it",
				async () => {
					const user = await createTestUser();
					const testCase = await createTestCase(user.id);
					const goal = await createTestElement(testCase.id, user.id, {
						elementType: "GOAL",
					});
					const claim = await createTestElement(testCase.id, user.id, {
						elementType: "PROPERTY_CLAIM",
						parentId: goal.id,
					});
					const newId = `element-loop-${Date.now()}`;

					await expectLoopRefused(
						user.id,
						testCase.id,
						[
							{
								type: "create",
								elementId: newId,
								parentId: claim.id,
								data: {
									id: newId,
									type: "PROPERTY_CLAIM",
									name: "P9",
									description: "Created beneath the claim",
									inSandbox: false,
								},
							},
							move(claim.id, newId),
						],
						claim.id,
						{ [claim.id]: goal.id }
					);
					expect(
						await prisma.assuranceElement.findUnique({ where: { id: newId } })
					).toBeNull();
				},
				LOOP_TIMEOUT
			);
		});

		it("allows a valid re-parent that does not create a cycle", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const mover = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
			});
			const newParent = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
			});

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const changes: ElementChange[] = [
				{
					type: "update",
					elementId: mover.id,
					data: { parentId: newParent.id },
				},
			];

			const data = expectSuccess(
				await applyBatchUpdate(user.id, testCase.id, changes)
			);
			expect(data.summary.updated).toBe(1);

			const moved = await prisma.assuranceElement.findUnique({
				where: { id: mover.id },
			});
			expect(moved?.parentId).toBe(newParent.id);
		});

		it("detects a circular reference among several updates in the same batch (multi-root BFS)", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			// One safe re-parent, unrelated to the cycle below.
			const validMover = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
			});
			const validTarget = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
			});
			// A cycle two levels deep.
			const root = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
			});
			const child = await createTestElement(testCase.id, user.id, {
				elementType: "STRATEGY",
				parentId: root.id,
			});
			const grandchild = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				parentId: child.id,
			});

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const changes: ElementChange[] = [
				{
					type: "update",
					elementId: validMover.id,
					data: { parentId: validTarget.id },
				},
				{
					type: "update",
					elementId: root.id,
					data: { parentId: grandchild.id },
				},
			];

			expectError(
				await applyBatchUpdate(user.id, testCase.id, changes),
				`Circular reference detected when moving element ${root.id}`
			);

			// Atomic — the valid re-parent in the same batch must also be
			// rolled back, even though it wasn't the one that failed.
			const unmoved = await prisma.assuranceElement.findUnique({
				where: { id: validMover.id },
			});
			expect(unmoved?.parentId).toBeNull();
		});

		it("shares one BFS sweep across N update roots instead of one walk per update", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const validTarget = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
			});
			// Five independent, single-level, cycle-free roots. A per-update
			// walk (one getDescendantIds call per update) would issue 5
			// descendant-fetch queries here — one per root, each terminating
			// immediately since none of these roots have children. The
			// shared BFS instead fetches every root's children in one
			// findMany, then one more findMany confirms none of those
			// children have children of their own: 2 queries total,
			// regardless of how many roots are in the batch.
			const roots: Awaited<ReturnType<typeof createTestElement>>[] = [];
			for (let i = 0; i < 5; i++) {
				const root = await createTestElement(testCase.id, user.id, {
					elementType: "STRATEGY",
				});
				await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					parentId: root.id,
				});
				roots.push(root);
			}

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const spy = spyOnSql();
			const changes: ElementChange[] = roots.map((root) => ({
				type: "update",
				elementId: root.id,
				data: { parentId: validTarget.id },
			}));
			const data = expectSuccess(
				await applyBatchUpdate(user.id, testCase.id, changes)
			);
			const texts = sqlTextsFrom(spy);
			spy.mockRestore();

			expect(data.summary.updated).toBe(roots.length);

			const descendantQueries = texts.filter((t) =>
				t.includes('"parent_id" IN')
			);
			expect(descendantQueries.length).toBe(2);
			expect(descendantQueries.length).toBeLessThan(roots.length);
		});
	});

	/**
	 * perf/n-plus-one-batching (2026-08-25): applyUpdates now fetches
	 * {level, elementType} for every moved element and every referenced new
	 * parent in two batched findMany calls, with a local `recalculatedLevels`
	 * map correcting for parents that were themselves moved earlier in the
	 * same batch — the trickiest new logic in the commit, and previously
	 * uncovered.
	 */
	describe("intra-batch level chaining (applyUpdates)", () => {
		it("resolves levels sequentially when a parent move and a child-of-that-parent move share a batch", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const goal = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
			});
			// newParent is a top-level property claim (level resolves to 1
			// once the service touches it — direct factory inserts leave
			// `level` null, same as production rows created outside this
			// service).
			const newParent = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				parentId: goal.id,
			});
			const claimA = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				parentId: goal.id,
			});
			const claimB = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				parentId: goal.id,
			});

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			// A moves under newParent (level 1) FIRST, then B moves under A
			// in the SAME call. If levels were computed from a stale
			// pre-transaction snapshot instead of chaining, B would resolve
			// against A's OLD level rather than the level A gets in this
			// same batch.
			const changes: ElementChange[] = [
				{
					type: "update",
					elementId: claimA.id,
					data: { parentId: newParent.id },
				},
				{
					type: "update",
					elementId: claimB.id,
					data: { parentId: claimA.id },
				},
			];

			const data = expectSuccess(
				await applyBatchUpdate(user.id, testCase.id, changes)
			);
			expect(data.summary.updated).toBe(2);

			const [afterA, afterB] = await Promise.all([
				prisma.assuranceElement.findUnique({ where: { id: claimA.id } }),
				prisma.assuranceElement.findUnique({ where: { id: claimB.id } }),
			]);
			// newParent has no level set (null, treated as base 1), so A's
			// new level is 1 + 1 = 2.
			expect(afterA?.level).toBe(2);
			// B must chain off A's NEW level (2), not A's stale pre-batch
			// level (null) — 2 + 1 = 3.
			expect(afterB?.level).toBe(3);
		});

		/**
		 * fix/batch-level-order-independence (2026-08-25): levels are now
		 * resolved from the FINAL post-batch parent arrangement
		 * (`resolveFinalLevelsForBatch`), not by chaining updates in array
		 * order — so a child-move listed before its parent-move produces
		 * the SAME correct levels as the reverse order. Runs the batch both
		 * ways against fresh fixtures and asserts identical results.
		 */
		describe("order-independent level resolution", () => {
			it("resolves the same correct levels whether the child-move or the parent-move is listed first", async () => {
				const user = await createTestUser();

				async function runBatch(order: "child-first" | "parent-first") {
					const caseForRun = await createTestCase(user.id);
					const goal = await createTestElement(caseForRun.id, user.id, {
						elementType: "GOAL",
					});
					const newParent = await createTestElement(caseForRun.id, user.id, {
						elementType: "PROPERTY_CLAIM",
						parentId: goal.id,
					});
					const claimA = await createTestElement(caseForRun.id, user.id, {
						elementType: "PROPERTY_CLAIM",
						parentId: goal.id,
					});
					const claimB = await createTestElement(caseForRun.id, user.id, {
						elementType: "PROPERTY_CLAIM",
						parentId: goal.id,
					});

					const { applyBatchUpdate } = await import(
						"@/lib/services/case-batch-update-service"
					);

					const parentMove: ElementChange = {
						type: "update",
						elementId: claimA.id,
						data: { parentId: newParent.id },
					};
					const childMove: ElementChange = {
						type: "update",
						elementId: claimB.id,
						data: { parentId: claimA.id },
					};
					const changes: ElementChange[] =
						order === "child-first"
							? [childMove, parentMove]
							: [parentMove, childMove];

					const data = expectSuccess(
						await applyBatchUpdate(user.id, caseForRun.id, changes)
					);
					expect(data.summary.updated).toBe(2);

					const [afterA, afterB] = await Promise.all([
						prisma.assuranceElement.findUnique({ where: { id: claimA.id } }),
						prisma.assuranceElement.findUnique({ where: { id: claimB.id } }),
					]);
					return { levelA: afterA?.level, levelB: afterB?.level };
				}

				const childFirst = await runBatch("child-first");
				const parentFirst = await runBatch("parent-first");

				// A moves under newParent (level 1, since newParent's own
				// parent is the GOAL): A's new level is 1 + 1 = 2.
				expect(childFirst.levelA).toBe(2);
				expect(parentFirst.levelA).toBe(2);
				// B moves under A. Correctly chained off A's FINAL level (2),
				// not A's stale pre-batch level: B's new level is 2 + 1 = 3 —
				// identically, regardless of which update was listed first.
				expect(childFirst.levelB).toBe(3);
				expect(parentFirst.levelB).toBe(3);
				expect(childFirst).toEqual(parentFirst);
			});

			it("still rejects a cycle created purely by this batch's own moves (not visible to the pre-batch descendant check)", async () => {
				const user = await createTestUser();
				const testCase = await createTestCase(user.id);
				const goal = await createTestElement(testCase.id, user.id, {
					elementType: "GOAL",
				});
				// Two property claims, both currently children of `goal` —
				// neither is a descendant of the other in the database, so
				// `validateUpdateParents`'s pre-batch BFS can't see the
				// cycle this batch is about to create by moving each under
				// the other.
				const claimX = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					parentId: goal.id,
				});
				const claimY = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					parentId: goal.id,
				});

				const { applyBatchUpdate } = await import(
					"@/lib/services/case-batch-update-service"
				);

				const changes: ElementChange[] = [
					{
						type: "update",
						elementId: claimX.id,
						data: { parentId: claimY.id },
					},
					{
						type: "update",
						elementId: claimY.id,
						data: { parentId: claimX.id },
					},
				];

				const result = await applyBatchUpdate(user.id, testCase.id, changes);
				expect("error" in result).toBe(true);
				if ("error" in result) {
					expect(
						result.error.startsWith(
							"Circular reference detected when moving element "
						)
					).toBe(true);
				}

				// Atomic — neither move should have been applied.
				const [unmovedX, unmovedY] = await Promise.all([
					prisma.assuranceElement.findUnique({ where: { id: claimX.id } }),
					prisma.assuranceElement.findUnique({ where: { id: claimY.id } }),
				]);
				expect(unmovedX?.parentId).toBe(goal.id);
				expect(unmovedY?.parentId).toBe(goal.id);
			});
		});

		describe("descendant cascade recompute", () => {
			it("recomputes an un-listed descendant's level when its ancestor is moved deeper in the same batch", async () => {
				const user = await createTestUser();
				const testCase = await createTestCase(user.id);
				const goal = await createTestElement(testCase.id, user.id, {
					elementType: "GOAL",
				});
				const newParent = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					parentId: goal.id,
				});
				// claimA moves under newParent (new level 2). claimChild
				// stays put — it is NOT listed in `changes` — but its
				// parent (claimA) just got deeper, so claimChild's level
				// must cascade from 2 (1 + 1, under the old top-level
				// claimA) to 3 (2 + 1, under claimA's new level).
				const claimA = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					parentId: goal.id,
				});
				const claimChildRaw = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					parentId: claimA.id,
				});
				const claimChild = await prisma.assuranceElement.update({
					where: { id: claimChildRaw.id },
					data: { level: 2 },
				});
				const claimGrandchildRaw = await createTestElement(
					testCase.id,
					user.id,
					{
						elementType: "PROPERTY_CLAIM",
						parentId: claimChild.id,
					}
				);
				const claimGrandchild = await prisma.assuranceElement.update({
					where: { id: claimGrandchildRaw.id },
					data: { level: 3 },
				});

				const { applyBatchUpdate } = await import(
					"@/lib/services/case-batch-update-service"
				);

				const changes: ElementChange[] = [
					{
						type: "update",
						elementId: claimA.id,
						data: { parentId: newParent.id },
					},
				];

				const data = expectSuccess(
					await applyBatchUpdate(user.id, testCase.id, changes)
				);
				expect(data.summary.updated).toBe(1);

				const [afterA, afterChild, afterGrandchild] = await Promise.all([
					prisma.assuranceElement.findUnique({ where: { id: claimA.id } }),
					prisma.assuranceElement.findUnique({ where: { id: claimChild.id } }),
					prisma.assuranceElement.findUnique({
						where: { id: claimGrandchild.id },
					}),
				]);
				expect(afterA?.level).toBe(2);
				expect(afterChild?.level).toBe(3);
				expect(afterGrandchild?.level).toBe(4);
			});

			/**
			 * QA follow-up (fix/batch-level-order-independence): a moved
			 * element's descendant can ITSELF be explicitly moved elsewhere
			 * in the same batch. `cascadeFromRoot` documents that it stops
			 * descending at such a node (its level comes from
			 * `resolveFinalLevelsForBatch`/its own separate `cascadeFromRoot`
			 * call instead) — this pins that both halves actually produce
			 * the right numbers: the nested mover resolves off its OWN new
			 * parent (not the ancestor that moved above it), and ITS
			 * un-listed child cascades from the nested mover's new position,
			 * not from the top-level move.
			 */
			it("resolves a nested mover (a moved descendant of another moved element) from its own new parent, and cascades its own un-listed child from there", async () => {
				const user = await createTestUser();
				const testCase = await createTestCase(user.id);
				const goal = await createTestElement(testCase.id, user.id, {
					elementType: "GOAL",
				});

				// A's new parent chain: x1 (level 1) -> x (level 2).
				const x1 = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					parentId: goal.id,
				});
				await prisma.assuranceElement.update({
					where: { id: x1.id },
					data: { level: 1 },
				});
				const x = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					parentId: x1.id,
				});
				await prisma.assuranceElement.update({
					where: { id: x.id },
					data: { level: 2 },
				});

				// B's new parent chain: y1 (level 1) -> y2 (level 2) -> y
				// (level 3) — deliberately deeper than A's target, so a bug
				// that resolved B off A's new position (rather than B's own
				// new parent y) would produce a visibly different, wrong
				// number.
				const y1 = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					parentId: goal.id,
				});
				await prisma.assuranceElement.update({
					where: { id: y1.id },
					data: { level: 1 },
				});
				const y2 = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					parentId: y1.id,
				});
				await prisma.assuranceElement.update({
					where: { id: y2.id },
					data: { level: 2 },
				});
				const y = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					parentId: y2.id,
				});
				await prisma.assuranceElement.update({
					where: { id: y.id },
					data: { level: 3 },
				});

				// The pre-batch chain being rearranged: a (level 1, child of
				// goal) -> b (level 2, child of a) -> c (level 3, child of
				// b, NOT listed in this batch's changes).
				const a = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					parentId: goal.id,
				});
				await prisma.assuranceElement.update({
					where: { id: a.id },
					data: { level: 1 },
				});
				const b = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					parentId: a.id,
				});
				await prisma.assuranceElement.update({
					where: { id: b.id },
					data: { level: 2 },
				});
				const c = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					parentId: b.id,
				});
				await prisma.assuranceElement.update({
					where: { id: c.id },
					data: { level: 3 },
				});

				const { applyBatchUpdate } = await import(
					"@/lib/services/case-batch-update-service"
				);

				// a moves under x (independent target); b — a's own
				// pre-batch child — moves under y (also independent, NOT
				// under a's new position). c is left unlisted.
				const changes: ElementChange[] = [
					{
						type: "update",
						elementId: a.id,
						data: { parentId: x.id },
					},
					{
						type: "update",
						elementId: b.id,
						data: { parentId: y.id },
					},
				];

				const data = expectSuccess(
					await applyBatchUpdate(user.id, testCase.id, changes)
				);
				expect(data.summary.updated).toBe(2);

				const [afterA, afterB, afterC] = await Promise.all([
					prisma.assuranceElement.findUnique({ where: { id: a.id } }),
					prisma.assuranceElement.findUnique({ where: { id: b.id } }),
					prisma.assuranceElement.findUnique({ where: { id: c.id } }),
				]);

				// a resolves off x (level 2): 2 + 1 = 3.
				expect(afterA?.level).toBe(3);
				// b resolves off ITS OWN new parent y (level 3), not off a's
				// new level: 3 + 1 = 4. If the cascade/resolution wrongly
				// chained b off a instead, this would read 4 too by
				// coincidence in some configurations — the un-listed
				// grandchild assertion below is what actually distinguishes
				// "chained off a" from "resolved off b's own new parent".
				expect(afterB?.level).toBe(4);
				// c is un-listed, and its parent b is itself a nested mover
				// (a moved descendant of a moved element). c must cascade
				// from b's NEW position (4 + 1 = 5), not be left at its
				// stale pre-batch value (3) and not be swept up into a's
				// cascade (which must stop at b, since b is a listed move).
				expect(afterC?.level).toBe(5);
			});

			/**
			 * QA follow-up: three generations moved in the same batch,
			 * listed in the worst possible order (child first, grandparent
			 * last — the exact reverse of the dependency order a naive
			 * chaining implementation would need).
			 */
			it("resolves a three-generation move chain correctly when listed child-first, parent-second, grandparent-last", async () => {
				const user = await createTestUser();
				const testCase = await createTestCase(user.id);
				const goal = await createTestElement(testCase.id, user.id, {
					elementType: "GOAL",
				});
				// Grandparent's new external target: root (level 2).
				const root1 = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					parentId: goal.id,
				});
				await prisma.assuranceElement.update({
					where: { id: root1.id },
					data: { level: 1 },
				});
				const root = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					parentId: root1.id,
				});
				await prisma.assuranceElement.update({
					where: { id: root.id },
					data: { level: 2 },
				});

				const gp = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					parentId: goal.id,
				});
				const p = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					parentId: gp.id,
				});
				const ch = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					parentId: p.id,
				});

				const { applyBatchUpdate } = await import(
					"@/lib/services/case-batch-update-service"
				);

				// Worst-case order: the child-move needs its parent's FINAL
				// level, and the parent-move needs the grandparent's FINAL
				// level — both listed before the moves they depend on.
				const changes: ElementChange[] = [
					{ type: "update", elementId: ch.id, data: { parentId: p.id } },
					{ type: "update", elementId: p.id, data: { parentId: gp.id } },
					{ type: "update", elementId: gp.id, data: { parentId: root.id } },
				];

				const data = expectSuccess(
					await applyBatchUpdate(user.id, testCase.id, changes)
				);
				expect(data.summary.updated).toBe(3);

				const [afterGp, afterP, afterCh] = await Promise.all([
					prisma.assuranceElement.findUnique({ where: { id: gp.id } }),
					prisma.assuranceElement.findUnique({ where: { id: p.id } }),
					prisma.assuranceElement.findUnique({ where: { id: ch.id } }),
				]);

				// gp moves under root (level 2): 2 + 1 = 3.
				expect(afterGp?.level).toBe(3);
				// p moves under gp's FINAL level (3): 3 + 1 = 4.
				expect(afterP?.level).toBe(4);
				// ch moves under p's FINAL level (4): 4 + 1 = 5.
				expect(afterCh?.level).toBe(5);
			});

			/**
			 * QA follow-up: the cascade must also LOWER descendant levels
			 * when a move makes an element shallower, not just raise them
			 * (every existing cascade test only exercises a move that goes
			 * deeper).
			 */
			it("cascades a level DECREASE to un-listed descendants when a move makes an element shallower", async () => {
				const user = await createTestUser();
				const testCase = await createTestCase(user.id);
				const goal = await createTestElement(testCase.id, user.id, {
					elementType: "GOAL",
				});

				// mover's pre-batch chain: dp1 (1) -> dp2 (2) -> dp3 (3) ->
				// mover (4) -> moverChild (5).
				const dp1 = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					parentId: goal.id,
				});
				await prisma.assuranceElement.update({
					where: { id: dp1.id },
					data: { level: 1 },
				});
				const dp2 = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					parentId: dp1.id,
				});
				await prisma.assuranceElement.update({
					where: { id: dp2.id },
					data: { level: 2 },
				});
				const dp3 = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					parentId: dp2.id,
				});
				await prisma.assuranceElement.update({
					where: { id: dp3.id },
					data: { level: 3 },
				});
				const mover = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					parentId: dp3.id,
				});
				await prisma.assuranceElement.update({
					where: { id: mover.id },
					data: { level: 4 },
				});
				const moverChild = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					parentId: mover.id,
				});
				await prisma.assuranceElement.update({
					where: { id: moverChild.id },
					data: { level: 5 },
				});

				// mover's new, shallow target: a top-level property claim
				// (level 1, direct child of goal).
				const shallowTarget = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					parentId: goal.id,
				});
				await prisma.assuranceElement.update({
					where: { id: shallowTarget.id },
					data: { level: 1 },
				});

				const { applyBatchUpdate } = await import(
					"@/lib/services/case-batch-update-service"
				);

				const changes: ElementChange[] = [
					{
						type: "update",
						elementId: mover.id,
						data: { parentId: shallowTarget.id },
					},
				];

				const data = expectSuccess(
					await applyBatchUpdate(user.id, testCase.id, changes)
				);
				expect(data.summary.updated).toBe(1);

				const [afterMover, afterChild] = await Promise.all([
					prisma.assuranceElement.findUnique({ where: { id: mover.id } }),
					prisma.assuranceElement.findUnique({
						where: { id: moverChild.id },
					}),
				]);

				// mover: 1 + 1 = 2, DOWN from 4.
				expect(afterMover?.level).toBe(2);
				// moverChild cascades DOWN too: 2 + 1 = 3, from a stale 5.
				expect(afterChild?.level).toBe(3);
			});
		});

		/**
		 * QA follow-up: mirrors the existing "cycle created purely by this
		 * batch's own moves" test with the two updates listed in the
		 * OPPOSITE array order, to pin that cycle detection is as
		 * order-independent as level resolution itself.
		 */
		it("still rejects a batch-created cycle when the moves are listed in the reverse order", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const goal = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
			});
			const claimX = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				parentId: goal.id,
			});
			const claimY = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				parentId: goal.id,
			});

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			// Reverse of the existing test's order: Y's move is listed
			// before X's.
			const changes: ElementChange[] = [
				{
					type: "update",
					elementId: claimY.id,
					data: { parentId: claimX.id },
				},
				{
					type: "update",
					elementId: claimX.id,
					data: { parentId: claimY.id },
				},
			];

			const result = await applyBatchUpdate(user.id, testCase.id, changes);
			expect("error" in result).toBe(true);
			if ("error" in result) {
				expect(
					result.error.startsWith(
						"Circular reference detected when moving element "
					)
				).toBe(true);
			}

			const [unmovedX, unmovedY] = await Promise.all([
				prisma.assuranceElement.findUnique({ where: { id: claimX.id } }),
				prisma.assuranceElement.findUnique({ where: { id: claimY.id } }),
			]);
			expect(unmovedX?.parentId).toBe(goal.id);
			expect(unmovedY?.parentId).toBe(goal.id);
		});

		/**
		 * QA follow-up: evidence elements are linked via evidence_links, not
		 * parented (`buildCreateData` always forces their `parentId` to
		 * null) — this pins that an evidence element riding along in a
		 * batch that also moves property claims is never swept into level
		 * resolution or the descendant cascade.
		 */
		it("leaves an evidence element's level and parentId untouched by a batch that also moves property claims", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const goal = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
			});
			const claim = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				parentId: goal.id,
			});
			await prisma.assuranceElement.update({
				where: { id: claim.id },
				data: { level: 1 },
			});
			const newParent = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				parentId: goal.id,
			});
			await prisma.assuranceElement.update({
				where: { id: newParent.id },
				data: { level: 1 },
			});
			const evidence = await createTestElement(testCase.id, user.id, {
				elementType: "EVIDENCE",
				name: "Supporting Evidence",
			});
			expect(evidence.parentId).toBeNull();
			expect(evidence.level).toBeNull();

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const changes: ElementChange[] = [
				{
					type: "update",
					elementId: claim.id,
					data: { parentId: newParent.id },
				},
				{
					type: "update",
					elementId: evidence.id,
					data: { name: "E1" },
				},
				{
					type: "link_evidence",
					evidenceId: evidence.id,
					claimId: claim.id,
				},
			];

			const data = expectSuccess(
				await applyBatchUpdate(user.id, testCase.id, changes)
			);
			expect(data.summary.updated).toBe(2);

			const afterEvidence = await prisma.assuranceElement.findUnique({
				where: { id: evidence.id },
			});
			expect(afterEvidence?.name).toBe("E1");
			// Never entered level resolution or the cascade — stays null and
			// unparented, evidence-link table carries the association.
			expect(afterEvidence?.level).toBeNull();
			expect(afterEvidence?.parentId).toBeNull();

			const link = await prisma.evidenceLink.findFirst({
				where: { evidenceId: evidence.id, claimId: claim.id },
			});
			expect(link).not.toBeNull();
		});

		/**
		 * QA follow-up: the descendant cascade added by this commit
		 * (`resolveDescendantCascadeLevels`/`applyCascadeLevelUpdates`) is
		 * exactly the kind of change the existing N+1 query-count seam
		 * exists to protect — pins that recomputing 6 un-listed descendants
		 * across 2 distinct new levels costs one descendant-row fetch and
		 * one grouped `updateMany` per distinct level (2 updateManys), not
		 * one query per descendant.
		 */
		it("cascades N un-listed descendants across few distinct levels with one descendant fetch and one updateMany per distinct level", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const goal = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
			});
			const newParent = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				parentId: goal.id,
			});
			await prisma.assuranceElement.update({
				where: { id: newParent.id },
				data: { level: 1 },
			});

			// mover: level 1 (child of goal) -> moves under newParent
			// (level 1), so mover's new level is 2.
			const mover = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				parentId: goal.id,
			});
			await prisma.assuranceElement.update({
				where: { id: mover.id },
				data: { level: 1 },
			});

			// Three children of mover (all level 2 pre-batch, un-listed —
			// must cascade to 3), each with one child of its own (level 3
			// pre-batch, un-listed — must cascade to 4).
			for (let i = 0; i < 3; i++) {
				const child = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					parentId: mover.id,
				});
				await prisma.assuranceElement.update({
					where: { id: child.id },
					data: { level: 2 },
				});
				const grandchild = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					parentId: child.id,
				});
				await prisma.assuranceElement.update({
					where: { id: grandchild.id },
					data: { level: 3 },
				});
			}

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const changes: ElementChange[] = [
				{
					type: "update",
					elementId: mover.id,
					data: { parentId: newParent.id },
				},
			];

			const spy = spyOnSql();
			const data = expectSuccess(
				await applyBatchUpdate(user.id, testCase.id, changes)
			);
			const texts = sqlTextsFrom(spy);
			spy.mockRestore();

			expect(data.summary.updated).toBe(1);

			// Confirm the cascade actually ran and produced the expected
			// two distinct new levels (3 for the 3 children, 4 for the 3
			// grandchildren) before asserting query shape — a query-count
			// assertion alone can't tell "correctly batched" from "silently
			// did nothing".
			const descendants = await prisma.assuranceElement.findMany({
				where: { parentId: mover.id },
				select: { level: true },
			});
			expect(descendants.map((d) => d.level).sort()).toEqual([3, 3, 3]);
			const descendantsWithIds = await prisma.assuranceElement.findMany({
				where: { parentId: mover.id },
				select: { id: true, level: true },
			});
			const grandDescendants = await prisma.assuranceElement.findMany({
				where: { parentId: { in: descendantsWithIds.map((d) => d.id) } },
				select: { level: true },
			});
			expect(grandDescendants.map((d) => d.level).sort()).toEqual([4, 4, 4]);

			// One shared findMany for the descendant rows the cascade walks
			// (id/parent_id/element_type), regardless of how many
			// descendants exist.
			const descendantFetches = texts.filter((t) =>
				t.startsWith(
					'SELECT "public"."assurance_elements"."id", "public"."assurance_elements"."parent_id", "public"."assurance_elements"."element_type"'
				)
			);
			expect(descendantFetches.length).toBe(1);

			// One grouped updateMany per distinct new level (2: level 3 and
			// level 4), not one UPDATE per descendant (which would be 6).
			const cascadeUpdateManys = texts.filter((t) =>
				t.startsWith('UPDATE "public"."assurance_elements" SET "level"')
			);
			expect(cascadeUpdateManys.length).toBe(2);
			expect(cascadeUpdateManys.length).toBeLessThan(6);
		});
	});

	/**
	 * perf/n-plus-one-batching (2026-08-25): direct query-count assertions
	 * for the two batching changes most at risk of a silent N+1 regression
	 * creeping back in. Counts SQL via `Client.prototype.query` (see
	 * `spyOnSql` above) rather than mocking Prisma, specifically because
	 * some of the batched queries under test run through `tx`, not the
	 * top-level `prisma` client.
	 */
	describe("query-count regressions (N+1 batching)", () => {
		it("issues one parent lookup for N creates that share an existing parent, not one per create", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const parent = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
			});

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const ids = Array.from(
				{ length: 5 },
				(_, i) => `el-create-count-${Date.now()}-${i}`
			);
			const changes: ElementChange[] = ids.map((id, i) => ({
				type: "create",
				elementId: id,
				parentId: parent.id,
				data: {
					id,
					type: "GOAL",
					name: `CG${i + 1}`,
					description: "batched create",
					inSandbox: false,
					isDefeater: true,
				},
			}));

			const spy = spyOnSql();
			const data = expectSuccess(
				await applyBatchUpdate(user.id, testCase.id, changes)
			);
			const texts = sqlTextsFrom(spy);
			spy.mockRestore();

			expect(data.summary.created).toBe(ids.length);

			// Proof the counter observes tx-scoped queries, not just
			// top-level ones: every create runs via `tx.assuranceElement
			// .create` inside `prisma.$transaction`, so this asserts a
			// nonzero, exact count on a query we KNOW only exists inside the
			// transaction — a vacuous counter (one that silently sees
			// nothing from `tx`) would report 0 here instead of 5.
			const insertCount = texts.filter((t) =>
				t.startsWith('INSERT INTO "public"."assurance_elements"')
			).length;
			expect(insertCount).toBe(ids.length);

			// The actual batching assertion: one shared parent-existence
			// lookup for all 5 creates, not one findUnique per create.
			const parentLookups = texts.filter((t) =>
				t.startsWith(
					'SELECT "public"."assurance_elements"."id" FROM "public"."assurance_elements" WHERE ("public"."assurance_elements"."id" IN'
				)
			);
			expect(parentLookups.length).toBe(1);
		});

		it("issues two level-info lookups for N moves under the same unrelated parent, not up to 2N", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const oldParent = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
			});
			const newParent = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
			});
			const claims = await Promise.all(
				Array.from({ length: 3 }, () =>
					createTestElement(testCase.id, user.id, {
						elementType: "PROPERTY_CLAIM",
						parentId: oldParent.id,
					})
				)
			);

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const changes: ElementChange[] = claims.map((claim) => ({
				type: "update",
				elementId: claim.id,
				data: { parentId: newParent.id },
			}));

			const spy = spyOnSql();
			const data = expectSuccess(
				await applyBatchUpdate(user.id, testCase.id, changes)
			);
			const texts = sqlTextsFrom(spy);
			spy.mockRestore();

			expect(data.summary.updated).toBe(claims.length);

			// Proof of tx-scoped visibility: one UPDATE per moved element,
			// all issued via `tx.assuranceElement.update`.
			const updateCount = texts.filter((t) =>
				t.startsWith('UPDATE "public"."assurance_elements" SET "parent_id"')
			).length;
			expect(updateCount).toBe(claims.length);

			// fetchLevelInfo runs twice per applyUpdates call regardless of
			// batch size: once for the moved elements' own type
			// (ownTypeById), once for the referenced new parents'
			// {level, elementType} (parentInfoById) — deduplicated by id, so
			// 3 moves under the SAME new parent still cost 2 queries, not
			// up to 2*3 = 6.
			const levelInfoLookups = texts.filter((t) =>
				t.startsWith(
					'SELECT "public"."assurance_elements"."id", "public"."assurance_elements"."level"'
				)
			);
			expect(levelInfoLookups.length).toBe(2);
		});
	});

	/**
	 * perf/n-plus-one-batching (2026-08-25): applyLinkEvidence/
	 * applyUnlinkEvidence now use a single createMany(skipDuplicates) /
	 * deleteMany(OR[...]) instead of a per-item findFirst-then-create /
	 * delete. These pin that the batched replacements keep the same
	 * idempotency semantics as the old per-item logic.
	 */
	describe("evidence link idempotency", () => {
		it("linking an already-linked evidence-claim pair again succeeds silently and does not duplicate the link", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const claim = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
			});
			const evidence = await createTestElement(testCase.id, user.id, {
				elementType: "EVIDENCE",
			});

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const changes: ElementChange[] = [
				{
					type: "link_evidence",
					evidenceId: evidence.id,
					claimId: claim.id,
				},
			];

			expectSuccess(await applyBatchUpdate(user.id, testCase.id, changes));
			// Link again — same pair, already linked.
			expectSuccess(await applyBatchUpdate(user.id, testCase.id, changes));

			const linkCount = await prisma.evidenceLink.count({
				where: { evidenceId: evidence.id, claimId: claim.id },
			});
			expect(linkCount).toBe(1);
		});

		it("unlinking a non-existent evidence-claim pair is a silent no-op", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const claim = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
			});
			const evidence = await createTestElement(testCase.id, user.id, {
				elementType: "EVIDENCE",
			});
			// Never linked.

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const changes: ElementChange[] = [
				{
					type: "unlink_evidence",
					evidenceId: evidence.id,
					claimId: claim.id,
				},
			];

			const data = expectSuccess(
				await applyBatchUpdate(user.id, testCase.id, changes)
			);
			// unlink changes don't have their own summary counter — success
			// with no error is the observable behaviour (matches the old
			// per-item deleteMany, which is also a no-op on zero matching
			// rows).
			expect(data.summary.deleted).toBe(0);

			const linkCount = await prisma.evidenceLink.count({
				where: { evidenceId: evidence.id, claimId: claim.id },
			});
			expect(linkCount).toBe(0);
		});
	});

	/**
	 * COVERAGE FIX (2026-08-25 fallow round): `resolveParentLevel` — the
	 * level-resolution closure inside `applyCreates` — was reachable only
	 * through a batch CREATE of a PROPERTY_CLAIM with a `parentId`, a path
	 * no existing test drove through (flagged at 0% coverage, CRAP 30.0).
	 * This test exercises both of its branches in one batch: a property
	 * claim parented to an element that already exists in the database
	 * (the "external parent" branch), and a second property claim parented
	 * to that FIRST one, which is only created earlier in this same batch
	 * (the "within-batch parent" branch).
	 */
	describe("level calculation via applyCreates (resolveParentLevel coverage)", () => {
		it("computes levels for a batch that creates a property claim under an existing parent, then another under it", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			// Existing property claim with no level set (null) — resolveParentLevel
			// treats a null parent level as 1, per its `parentLevel ?? 1` rule.
			const existingClaim = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
			});

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const childId = `element-level-child-${Date.now()}`;
			const grandchildId = `element-level-grandchild-${Date.now()}`;

			const changes: ElementChange[] = [
				{
					type: "create",
					elementId: childId,
					parentId: existingClaim.id,
					data: {
						id: childId,
						type: "PROPERTY_CLAIM",
						name: "P1",
						description: "Parented to an element already in the database",
						inSandbox: false,
					},
				},
				{
					type: "create",
					elementId: grandchildId,
					parentId: childId,
					data: {
						id: grandchildId,
						type: "PROPERTY_CLAIM",
						name: "P1.1",
						description:
							"Parented to another element created earlier in this same batch",
						inSandbox: false,
					},
				},
			];

			expectSuccess(await applyBatchUpdate(user.id, testCase.id, changes));

			const child = await prisma.assuranceElement.findUnique({
				where: { id: childId },
			});
			const grandchild = await prisma.assuranceElement.findUnique({
				where: { id: grandchildId },
			});

			// existingClaim.level is null -> treated as 1, so child = 1 + 1 = 2.
			expect(child?.level).toBe(2);
			// child isn't in the database yet when grandchild's level is
			// resolved (parent-before-child insert order within the same
			// transaction) — resolveParentLevel must resolve it from the
			// within-batch createMap/levelById tracking, not a DB read.
			expect(grandchild?.level).toBe(3);
		});
	});

	/**
	 * TEA — Batch endpoint does not verify element ownership against the
	 * case: `validateEditAccess` only confirms the caller has EDIT access to
	 * the TARGET case, never that the element ids the batch actually touches
	 * belong to that case. Without `validateElementOwnership`, a user with
	 * edit access to case A could write to, delete, re-parent, or evidence-
	 * link/unlink elements that live in case B (IDOR). Every change type
	 * that references an id expected to already exist is covered here.
	 */
	describe("cross-case element ownership (IDOR guard)", () => {
		it("rejects an update targeting an element that belongs to a different case", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const otherCase = await createTestCase(user.id);
			const foreignElement = await createTestElement(otherCase.id, user.id, {
				elementType: "GOAL",
			});

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const changes: ElementChange[] = [
				{
					type: "update",
					elementId: foreignElement.id,
					data: { name: "Hijacked" },
				},
			];

			expectError(await applyBatchUpdate(user.id, testCase.id, changes));

			const unchanged = await prisma.assuranceElement.findUnique({
				where: { id: foreignElement.id },
			});
			expect(unchanged?.name).not.toBe("Hijacked");
		});

		it("rejects a delete targeting an element that belongs to a different case", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const otherCase = await createTestCase(user.id);
			const foreignElement = await createTestElement(otherCase.id, user.id, {
				elementType: "GOAL",
			});

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const changes: ElementChange[] = [
				{ type: "delete", elementId: foreignElement.id },
			];

			expectError(await applyBatchUpdate(user.id, testCase.id, changes));

			const stillThere = await prisma.assuranceElement.findUnique({
				where: { id: foreignElement.id },
			});
			expect(stillThere).not.toBeNull();
		});

		it("rejects a create whose parentId belongs to a different case", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const otherCase = await createTestCase(user.id);
			const foreignParent = await createTestElement(otherCase.id, user.id, {
				elementType: "GOAL",
			});

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const newId = `element-foreign-parent-${Date.now()}`;
			const changes: ElementChange[] = [
				{
					type: "create",
					elementId: newId,
					parentId: foreignParent.id,
					data: {
						id: newId,
						type: "PROPERTY_CLAIM",
						name: "Smuggled Under Foreign Parent",
						description: "Should never be created",
						inSandbox: false,
					},
				},
			];

			expectError(await applyBatchUpdate(user.id, testCase.id, changes));

			const created = await prisma.assuranceElement.findUnique({
				where: { id: newId },
			});
			expect(created).toBeNull();
		});

		it("rejects an update that moves an element to a parentId belonging to a different case", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const mover = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
			});
			const otherCase = await createTestCase(user.id);
			const foreignParent = await createTestElement(otherCase.id, user.id, {
				elementType: "GOAL",
			});

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const changes: ElementChange[] = [
				{
					type: "update",
					elementId: mover.id,
					data: { parentId: foreignParent.id },
				},
			];

			expectError(await applyBatchUpdate(user.id, testCase.id, changes));

			const unmoved = await prisma.assuranceElement.findUnique({
				where: { id: mover.id },
			});
			expect(unmoved?.parentId).toBeNull();
		});

		it("rejects link_evidence when the evidenceId belongs to a different case", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const claim = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
			});
			const otherCase = await createTestCase(user.id);
			const foreignEvidence = await createTestElement(otherCase.id, user.id, {
				elementType: "EVIDENCE",
			});

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const changes: ElementChange[] = [
				{
					type: "link_evidence",
					evidenceId: foreignEvidence.id,
					claimId: claim.id,
				},
			];

			expectError(await applyBatchUpdate(user.id, testCase.id, changes));

			const link = await prisma.evidenceLink.findFirst({
				where: { evidenceId: foreignEvidence.id, claimId: claim.id },
			});
			expect(link).toBeNull();
		});

		it("rejects link_evidence when the claimId belongs to a different case", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const evidence = await createTestElement(testCase.id, user.id, {
				elementType: "EVIDENCE",
			});
			const otherCase = await createTestCase(user.id);
			const foreignClaim = await createTestElement(otherCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
			});

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const changes: ElementChange[] = [
				{
					type: "link_evidence",
					evidenceId: evidence.id,
					claimId: foreignClaim.id,
				},
			];

			expectError(await applyBatchUpdate(user.id, testCase.id, changes));

			const link = await prisma.evidenceLink.findFirst({
				where: { evidenceId: evidence.id, claimId: foreignClaim.id },
			});
			expect(link).toBeNull();
		});

		it("rejects unlink_evidence when the evidenceId belongs to a different case", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const claim = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
			});
			const otherCase = await createTestCase(user.id);
			const foreignEvidence = await createTestElement(otherCase.id, user.id, {
				elementType: "EVIDENCE",
			});

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const changes: ElementChange[] = [
				{
					type: "unlink_evidence",
					evidenceId: foreignEvidence.id,
					claimId: claim.id,
				},
			];

			expectError(await applyBatchUpdate(user.id, testCase.id, changes));
		});

		it("rejects unlink_evidence when the claimId belongs to a different case", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const evidence = await createTestElement(testCase.id, user.id, {
				elementType: "EVIDENCE",
			});
			const otherCase = await createTestCase(user.id);
			const foreignClaim = await createTestElement(otherCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
			});

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const changes: ElementChange[] = [
				{
					type: "unlink_evidence",
					evidenceId: evidence.id,
					claimId: foreignClaim.id,
				},
			];

			expectError(await applyBatchUpdate(user.id, testCase.id, changes));
		});

		it("rejects the whole batch when a referenced elementId does not exist at all", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const changes: ElementChange[] = [
				{
					type: "update",
					elementId: "00000000-0000-0000-0000-000000000099",
					data: { name: "Ghost" },
				},
			];

			expectError(await applyBatchUpdate(user.id, testCase.id, changes));
		});

		it("accepts a batch-created id used as a parentId elsewhere in the same batch", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const parentId = `element-ownership-parent-${Date.now()}`;
			const childId = `element-ownership-child-${Date.now()}`;
			const changes: ElementChange[] = [
				{
					type: "create",
					elementId: parentId,
					parentId: null,
					data: {
						id: parentId,
						type: "GOAL",
						name: "G1",
						description: "Created earlier in this same batch",
						inSandbox: false,
					},
				},
				{
					type: "create",
					elementId: childId,
					parentId,
					data: {
						id: childId,
						type: "STRATEGY",
						name: "S1",
						description: "Parented to a sibling create in this same batch",
						inSandbox: false,
					},
				},
			];

			const data = expectSuccess(
				await applyBatchUpdate(user.id, testCase.id, changes)
			);
			expect(data.summary.created).toBe(2);

			const child = await prisma.assuranceElement.findUnique({
				where: { id: childId },
			});
			expect(child?.parentId).toBe(parentId);
		});
	});

	/**
	 * TEA — Batch endpoint does not verify element ownership against the
	 * case (fold-in): the batch path's level rule (`levelFromParentInfo`,
	 * now `calculateLevelFromParentChain`) lacked the transparent-strategy
	 * grandparent hop that `element-service.ts`'s `calculatePropertyClaimLevel`
	 * already had for the single-element create route — a batch create under
	 * a STRATEGY silently landed at level 1 instead of following the
	 * grandparent PROPERTY_CLAIM. This pins that the batch and single-element
	 * paths now agree.
	 */
	describe("transparent-strategy grandparent hop (batch creates)", () => {
		it("computes a batch-created claim's level from its STRATEGY parent's PROPERTY_CLAIM grandparent", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const goal = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
			});
			// grandparent: a top-level property claim.
			const grandparent = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				parentId: goal.id,
			});
			await prisma.assuranceElement.update({
				where: { id: grandparent.id },
				data: { level: 1 },
			});
			// parent: a strategy directly under the grandparent claim.
			const strategy = await createTestElement(testCase.id, user.id, {
				elementType: "STRATEGY",
				parentId: grandparent.id,
			});

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const newId = `element-transparent-strategy-${Date.now()}`;
			const changes: ElementChange[] = [
				{
					type: "create",
					elementId: newId,
					parentId: strategy.id,
					data: {
						id: newId,
						type: "PROPERTY_CLAIM",
						name: "P1",
						description: "Should skip the strategy and use the grandparent",
						inSandbox: false,
					},
				},
			];

			expectSuccess(await applyBatchUpdate(user.id, testCase.id, changes));

			const created = await prisma.assuranceElement.findUnique({
				where: { id: newId },
			});
			// grandparent.level (1) + 1 = 2 — matches the single-element route
			// (element-service.ts's calculatePropertyClaimLevel).
			expect(created?.level).toBe(2);
		});
	});

	/**
	 * TEA — Batch endpoint does not verify element ownership against the
	 * case (fix round, nanaki-verified repro): a batch containing BOTH a
	 * delete AND a create for the SAME elementId let a foreign element's id
	 * slip through `validateElementOwnership`'s createdIds exemption — the
	 * exemption was meant only for parent-style references that a sibling
	 * create can legitimately satisfy, not for a delete's own target.
	 * `applyDeletes` runs before `applyCreates` and deletes by bare PK with
	 * no case filter, so this pattern hard-deleted the victim's row and
	 * recreated it under the attacker's case — a cross-case delete-and-
	 * hijack. `addAlways` now checks a delete's/update's own elementId
	 * unconditionally, regardless of what else the same batch creates.
	 */
	describe("delete+recreate id-reuse bypass (regression)", () => {
		it("rejects a batch that deletes and recreates the same id when that id belongs to a different case", async () => {
			const attacker = await createTestUser();
			const attackerCase = await createTestCase(attacker.id);
			const victimCase = await createTestCase(attacker.id);
			const victimElement = await createTestElement(
				victimCase.id,
				attacker.id,
				{ elementType: "GOAL", name: "Victim Element" }
			);

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			// Same elementId used for BOTH a delete and a create in one batch —
			// the id-reuse pattern that bypassed the old createdIds exemption.
			const changes: ElementChange[] = [
				{ type: "delete", elementId: victimElement.id },
				{
					type: "create",
					elementId: victimElement.id,
					parentId: null,
					data: {
						id: victimElement.id,
						type: "GOAL",
						name: "Hijacked Into Attacker Case",
						description: "Should never be created",
						inSandbox: false,
					},
				},
			];

			expectError(
				await applyBatchUpdate(attacker.id, attackerCase.id, changes)
			);

			// The victim's element must survive, untouched, in its own case.
			const stillThere = await prisma.assuranceElement.findUnique({
				where: { id: victimElement.id },
			});
			expect(stillThere).not.toBeNull();
			expect(stillThere?.caseId).toBe(victimCase.id);
			expect(stillThere?.name).toBe("Victim Element");
		});

		it("still allows a same-batch delete+recreate of the same id when the id genuinely belongs to the target case", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const element = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
				name: "Original",
			});

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const changes: ElementChange[] = [
				{ type: "delete", elementId: element.id },
				{
					type: "create",
					elementId: element.id,
					parentId: null,
					data: {
						id: element.id,
						type: "GOAL",
						name: "G1",
						description: "Legitimate delete+recreate within the owning case",
						inSandbox: false,
					},
				},
			];

			const data = expectSuccess(
				await applyBatchUpdate(user.id, testCase.id, changes)
			);
			expect(data.summary.created).toBe(1);
			expect(data.summary.deleted).toBe(1);

			const recreated = await prisma.assuranceElement.findUnique({
				where: { id: element.id },
			});
			expect(recreated?.name).toBe("G1");
			expect(recreated?.caseId).toBe(testCase.id);
		});
	});

	/**
	 * TEA — Batch endpoint does not verify element ownership against the
	 * case (fix round, vincent): `defeatsElementId` is a real FK to
	 * AssuranceElement (`defeatsElement` relation "Defeater",
	 * prisma/schema.prisma) carried on both the create and update payload
	 * shapes (lib/schemas/batch-update.ts), but `validateElementOwnership`
	 * never collected it — the same IDOR class already closed for
	 * `parentId` and the evidence-link ids. Scoped to the batch path only;
	 * the single-element route (element-service.ts) has the same gap,
	 * tracked as a separate issue.
	 */
	describe("deleting the elements a batch lists", () => {
		it("rolls the whole batch back when another change removed one of them first", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const goal = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
				name: "G1",
			});
			const removedFirst = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				name: "P1",
				parentId: goal.id,
			});
			const stays = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				name: "P2",
				parentId: goal.id,
			});
			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);
			// The batch has passed its checks; another change removes one of the
			// elements before the transaction that deletes them starts.
			const realTransaction = prisma.$transaction.bind(prisma) as (
				...args: unknown[]
			) => Promise<unknown>;
			vi.spyOn(prisma, "$transaction").mockImplementationOnce((async (
				...args: unknown[]
			) => {
				await prisma.assuranceElement.delete({
					where: { id: removedFirst.id },
				});
				return realTransaction(...args);
			}) as never);

			const result = await applyBatchUpdate(user.id, testCase.id, [
				{ type: "delete", elementId: removedFirst.id },
				{ type: "delete", elementId: stays.id },
			]);

			expectError(result, "Case has been modified by another user");
			expect("conflictDetected" in result && result.conflictDetected).toBe(
				true
			);
			expect(
				await prisma.assuranceElement.findUnique({ where: { id: stays.id } })
			).not.toBeNull();
		});
	});

	describe("moving an element out of a parent the same batch deletes", () => {
		it("applies a move the deletes do not take, and leaves the deleted parent's other children alone", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const goal = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
				name: "G1",
			});
			const first = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				name: "P1",
				parentId: goal.id,
			});
			const second = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				name: "P2",
				parentId: goal.id,
			});
			const moved = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				name: "P1.1",
				parentId: first.id,
			});
			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			// P2 is deleted, but P1.1 does not hang from it: its move is its own.
			const data = expectSuccess(
				await applyBatchUpdate(user.id, testCase.id, [
					{ type: "delete", elementId: second.id },
					{ type: "update", elementId: moved.id, data: { parentId: goal.id } },
				])
			);

			expect(data.summary).toEqual({ created: 0, updated: 1, deleted: 1 });
			const row = await prisma.assuranceElement.findUnique({
				where: { id: moved.id },
			});
			expect(row?.parentId).toBe(goal.id);
			expect(row?.deletedAt).toBeNull();
		});

		it("keeps the moved element, under its new parent, at the right level", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const goal = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
				name: "G1",
			});
			const parent = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				name: "P1",
				parentId: goal.id,
			});
			const moved = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				name: "P1.1",
				parentId: parent.id,
			});
			const staying = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				name: "P1.2",
				parentId: parent.id,
			});
			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const data = expectSuccess(
				await applyBatchUpdate(user.id, testCase.id, [
					{ type: "delete", elementId: parent.id },
					{ type: "delete", elementId: staying.id },
					{ type: "update", elementId: moved.id, data: { parentId: goal.id } },
				])
			);

			expect(data.summary).toEqual({ created: 0, updated: 1, deleted: 2 });
			const row = await prisma.assuranceElement.findUnique({
				where: { id: moved.id },
			});
			expect(row?.parentId).toBe(goal.id);
			expect(row?.level).toBe(1);
			expect(
				await prisma.assuranceElement.count({
					where: { id: { in: [parent.id, staying.id] }, deletedAt: null },
				})
			).toBe(0);
		});

		it("keeps the moved element when its new parent is created in the same batch", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const goal = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
				name: "G1",
			});
			const parent = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				name: "P1",
				parentId: goal.id,
			});
			const moved = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				name: "P1.1",
				parentId: parent.id,
			});
			const newId = crypto.randomUUID();
			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			expectSuccess(
				await applyBatchUpdate(user.id, testCase.id, [
					{ type: "delete", elementId: parent.id },
					{
						type: "create",
						elementId: newId,
						parentId: goal.id,
						data: {
							id: newId,
							type: "PROPERTY_CLAIM",
							name: "P2",
							description: "Made in the same edit",
							inSandbox: false,
						},
					},
					{ type: "update", elementId: moved.id, data: { parentId: newId } },
				])
			);

			const row = await prisma.assuranceElement.findUnique({
				where: { id: moved.id },
			});
			expect(row?.parentId).toBe(newId);
		});

		it("keeps the subtree of a moved element when only a grandparent is deleted", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const goal = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
				name: "G1",
			});
			const grandparent = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				name: "P1",
				parentId: goal.id,
			});
			const middle = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				name: "P1.1",
				parentId: grandparent.id,
			});
			const moved = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				name: "P1.1.1",
				parentId: middle.id,
			});
			const leaf = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				name: "P1.1.1.1",
				parentId: moved.id,
			});
			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			expectSuccess(
				await applyBatchUpdate(user.id, testCase.id, [
					{ type: "delete", elementId: grandparent.id },
					{ type: "update", elementId: moved.id, data: { parentId: goal.id } },
				])
			);

			const kept = await prisma.assuranceElement.findMany({
				where: { id: { in: [moved.id, leaf.id] } },
				orderBy: { name: "asc" },
			});
			expect(kept.map((row) => row.parentId)).toEqual([goal.id, moved.id]);
			expect(
				await prisma.assuranceElement.count({
					where: { id: { in: [grandparent.id, middle.id] }, deletedAt: null },
				})
			).toBe(0);
		});

		it("keeps a counter-goal moved from evidence the same batch deletes", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const goal = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
				name: "G1",
			});
			const claim = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				name: "P1",
				parentId: goal.id,
			});
			const evidence = await createTestElement(testCase.id, user.id, {
				elementType: "EVIDENCE",
				name: "E1",
			});
			const counterGoal = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
				name: "CG1",
				isDefeater: true,
				parentId: evidence.id,
			});
			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			expectSuccess(
				await applyBatchUpdate(user.id, testCase.id, [
					{ type: "delete", elementId: evidence.id },
					{
						type: "update",
						elementId: counterGoal.id,
						data: { parentId: claim.id },
					},
				])
			);

			const row = await prisma.assuranceElement.findUnique({
				where: { id: counterGoal.id },
			});
			expect(row?.parentId).toBe(claim.id);
			expect(
				await prisma.assuranceElement.count({
					where: { id: evidence.id, deletedAt: null },
				})
			).toBe(0);
		});
	});

	describe("defeatsElementId cross-case reference (regression)", () => {
		it("rejects a create whose defeatsElementId belongs to a different case", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const otherCase = await createTestCase(user.id);
			const foreignTarget = await createTestElement(otherCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
			});

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const newId = `element-defeats-foreign-create-${Date.now()}`;
			const changes: ElementChange[] = [
				{
					type: "create",
					elementId: newId,
					parentId: null,
					data: {
						id: newId,
						type: "PROPERTY_CLAIM",
						name: "Smuggled Defeater",
						description: "Should never be created",
						inSandbox: false,
						isDefeater: true,
						defeatsElementId: foreignTarget.id,
					},
				},
			];

			expectError(await applyBatchUpdate(user.id, testCase.id, changes));

			const created = await prisma.assuranceElement.findUnique({
				where: { id: newId },
			});
			expect(created).toBeNull();
		});

		it("rejects an update whose defeatsElementId belongs to a different case", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const claim = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				name: "Not Yet A Defeater",
			});
			const otherCase = await createTestCase(user.id);
			const foreignTarget = await createTestElement(otherCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
			});

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const changes: ElementChange[] = [
				{
					type: "update",
					elementId: claim.id,
					data: { isDefeater: true, defeatsElementId: foreignTarget.id },
				},
			];

			expectError(await applyBatchUpdate(user.id, testCase.id, changes));

			const unchanged = await prisma.assuranceElement.findUnique({
				where: { id: claim.id },
			});
			expect(unchanged?.defeatsElementId).toBeNull();
		});

		it("accepts a defeatsElementId that points at a sibling create in the same batch", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			// defeatsElementId is validated as a UUID by the element-data
			// validation layer (lib/schemas/element-validation.ts), so both
			// ids here must be real UUIDs, not the plain test-fixture strings
			// used for elementId elsewhere in this file.
			const targetId = crypto.randomUUID();
			const defeaterId = crypto.randomUUID();
			const changes: ElementChange[] = [
				{
					type: "create",
					elementId: targetId,
					parentId: null,
					data: {
						id: targetId,
						type: "PROPERTY_CLAIM",
						name: "P1",
						description: "Created in the same batch as its defeater",
						inSandbox: false,
					},
				},
				{
					type: "create",
					elementId: defeaterId,
					parentId: null,
					data: {
						id: defeaterId,
						type: "PROPERTY_CLAIM",
						// Defeater naming class (Chris's ruling, 2026-09-15 — D8 of
						// ADR 0005): a defeater property claim is named CP<n>, never
						// P<n> — see prefix-registry.test.ts and
						// element-service.test.ts's "name-format validation" suite.
						name: "CP1",
						description: "References a sibling create as its defeats target",
						inSandbox: false,
						isDefeater: true,
						defeatsElementId: targetId,
					},
				},
			];

			const data = expectSuccess(
				await applyBatchUpdate(user.id, testCase.id, changes)
			);
			expect(data.summary.created).toBe(2);

			const defeater = await prisma.assuranceElement.findUnique({
				where: { id: defeaterId },
			});
			expect(defeater?.defeatsElementId).toBe(targetId);
		});
	});

	/**
	 * TEA — Element name prefix validation (G, P, S, E) with plugin override
	 * seam, send-back: the batch/JSON-editor path wrote element names via raw
	 * Prisma calls (buildCreateData/buildUpdateData), bypassing the
	 * name-format check createElement/updateElement enforce — a user could
	 * rename an element to anything through the JSON editor. validateElementNames
	 * closes that gap; these pin it rejects the whole batch atomically (one
	 * bad name among several changes) and that conforming names still work.
	 */
	describe("element-name prefix validation (TEA-syntax)", () => {
		it("rejects a batch containing one non-conforming create name, writing nothing", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const goodId = `element-name-good-${Date.now()}`;
			const badId = `element-name-bad-${Date.now()}`;
			const changes: ElementChange[] = [
				{
					type: "create",
					elementId: goodId,
					parentId: null,
					data: {
						id: goodId,
						type: "GOAL",
						name: "G1",
						description: "Conforms — should never be persisted either",
						inSandbox: false,
						role: "TOP_LEVEL",
					},
				},
				{
					type: "create",
					elementId: badId,
					parentId: goodId,
					data: {
						id: badId,
						type: "STRATEGY",
						name: "Not A Conforming Name",
						description: "Fails the prefix check",
						inSandbox: false,
					},
				},
			];

			const result = await applyBatchUpdate(user.id, testCase.id, changes);
			expectError(
				result,
				new RegExp(
					`Strategy names must look like S1 or S1\\.1 \\(element ${badId}\\)`
				)
			);

			const goodElement = await prisma.assuranceElement.findUnique({
				where: { id: goodId },
			});
			const badElement = await prisma.assuranceElement.findUnique({
				where: { id: badId },
			});
			// Whole batch rejected atomically — the conforming create is not
			// persisted either, just like validateElementOwnership/
			// validateCreateParents' existing all-or-nothing behaviour.
			expect(goodElement).toBeNull();
			expect(badElement).toBeNull();
		});

		it("rejects a batch containing one non-conforming update name, leaving the existing element untouched", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const element = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				name: "P1",
			});

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const changes: ElementChange[] = [
				{
					type: "update",
					elementId: element.id,
					data: { name: "Renamed Freely" },
				},
			];

			expectError(
				await applyBatchUpdate(user.id, testCase.id, changes),
				new RegExp(
					`Property Claim names must look like P1 or P1\\.1 \\(element ${element.id}\\)`
				)
			);

			const unchanged = await prisma.assuranceElement.findUnique({
				where: { id: element.id },
			});
			expect(unchanged?.name).toBe("P1");
		});

		it("accepts a batch of creates and an update whose names all conform", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const existingClaim = await createTestElement(testCase.id, user.id, {
				elementType: "PROPERTY_CLAIM",
				name: "P1",
			});

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const goalId = `element-name-conforming-goal-${Date.now()}`;
			const changes: ElementChange[] = [
				{
					type: "create",
					elementId: goalId,
					parentId: null,
					data: {
						id: goalId,
						type: "GOAL",
						name: "G1",
						description: "Conforms to the GOAL prefix",
						inSandbox: false,
						role: "TOP_LEVEL",
					},
				},
				{
					type: "update",
					elementId: existingClaim.id,
					data: { name: "P1.1" },
				},
			];

			const data = expectSuccess(
				await applyBatchUpdate(user.id, testCase.id, changes)
			);
			expect(data.summary.created).toBe(1);
			expect(data.summary.updated).toBe(1);

			const created = await prisma.assuranceElement.findUnique({
				where: { id: goalId },
			});
			const updated = await prisma.assuranceElement.findUnique({
				where: { id: existingClaim.id },
			});
			expect(created?.name).toBe("G1");
			expect(updated?.name).toBe("P1.1");
		});

		it("passes a name through unchecked when the create/update doesn't touch it (null/absent stay optional)", async () => {
			const user = await createTestUser();
			const testCase = await createTestCase(user.id);
			const element = await createTestElement(testCase.id, user.id, {
				elementType: "GOAL",
				name: "G1",
			});

			const { applyBatchUpdate } = await import(
				"@/lib/services/case-batch-update-service"
			);

			const changes: ElementChange[] = [
				{
					type: "update",
					elementId: element.id,
					data: { description: "Only the description changes" },
				},
			];

			const data = expectSuccess(
				await applyBatchUpdate(user.id, testCase.id, changes)
			);
			expect(data.summary.updated).toBe(1);

			const updated = await prisma.assuranceElement.findUnique({
				where: { id: element.id },
			});
			expect(updated?.name).toBe("G1");
			expect(updated?.description).toBe("Only the description changes");
		});

		/**
		 * Defeater identifiers (Chris's ruling, 2026-09-15 — D8 of ADR 0005,
		 * "TEA — Defeater identifiers follow GSN (CP1, CG1, CE1)"): the
		 * JSON-editor path validates a name against the SAME defeater-aware
		 * class the single-element route does — confirming the design note's
		 * claim that the JSON editor "uses the same Zod schema, so [it]
		 * follows".
		 */
		describe("defeater naming class", () => {
			it("accepts a create whose name is CP-form when isDefeater is true", async () => {
				const user = await createTestUser();
				const testCase = await createTestCase(user.id);

				const { applyBatchUpdate } = await import(
					"@/lib/services/case-batch-update-service"
				);

				const defeaterId = `defeater-cp1-${Date.now()}`;
				const changes: ElementChange[] = [
					{
						type: "create",
						elementId: defeaterId,
						parentId: null,
						data: {
							id: defeaterId,
							type: "PROPERTY_CLAIM",
							name: "CP1",
							description: "A fresh defeater, named per the current ruling",
							inSandbox: false,
							isDefeater: true,
						},
					},
				];

				const data = expectSuccess(
					await applyBatchUpdate(user.id, testCase.id, changes)
				);
				expect(data.summary.created).toBe(1);

				const created = await prisma.assuranceElement.findUnique({
					where: { id: defeaterId },
				});
				expect(created?.name).toBe("CP1");
			});

			it("rejects a create whose name is CP-form when isDefeater is NOT set", async () => {
				const user = await createTestUser();
				const testCase = await createTestCase(user.id);

				const { applyBatchUpdate } = await import(
					"@/lib/services/case-batch-update-service"
				);

				const plainId = `plain-cp1-${Date.now()}`;
				const changes: ElementChange[] = [
					{
						type: "create",
						elementId: plainId,
						parentId: null,
						data: {
							id: plainId,
							type: "PROPERTY_CLAIM",
							name: "CP1",
							description: "Plain claim named in the defeater's form",
							inSandbox: false,
						},
					},
				];

				expectError(
					await applyBatchUpdate(user.id, testCase.id, changes),
					new RegExp(
						`Property Claim names must look like P1 or P1\\.1 \\(element ${plainId}\\)`
					)
				);
			});

			it("rejects an update renaming an EXISTING defeater to the plain form, using the element's stored isDefeater flag (not passed in this update's payload)", async () => {
				const user = await createTestUser();
				const testCase = await createTestCase(user.id);
				const defeater = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					name: "CP1",
					isDefeater: true,
				});

				const { applyBatchUpdate } = await import(
					"@/lib/services/case-batch-update-service"
				);

				const changes: ElementChange[] = [
					{
						type: "update",
						elementId: defeater.id,
						data: { name: "P1" },
					},
				];

				expectError(
					await applyBatchUpdate(user.id, testCase.id, changes),
					new RegExp(
						`Property Claim names must look like CP1 or CP1\\.1 \\(element ${defeater.id}\\)`
					)
				);

				const unchanged = await prisma.assuranceElement.findUnique({
					where: { id: defeater.id },
				});
				expect(unchanged?.name).toBe("CP1");
			});

			it("accepts an update that flips isDefeater and renames in the SAME change, using the update's OWN isDefeater value", async () => {
				const user = await createTestUser();
				const testCase = await createTestCase(user.id);
				const claim = await createTestElement(testCase.id, user.id, {
					elementType: "PROPERTY_CLAIM",
					name: "P1",
					isDefeater: false,
				});

				const { applyBatchUpdate } = await import(
					"@/lib/services/case-batch-update-service"
				);

				const changes: ElementChange[] = [
					{
						type: "update",
						elementId: claim.id,
						data: { name: "CP1", isDefeater: true },
					},
				];

				const data = expectSuccess(
					await applyBatchUpdate(user.id, testCase.id, changes)
				);
				expect(data.summary.updated).toBe(1);

				const updated = await prisma.assuranceElement.findUnique({
					where: { id: claim.id },
				});
				expect(updated?.name).toBe("CP1");
				expect(updated?.isDefeater).toBe(true);
			});

			/**
			 * Fix round 2 (vincent finding 2, ruled by cid, 2026-09-15 —
			 * "identifiers are always set by the app"): flipping isDefeater
			 * through the JSON-editor batch path without a rename used to
			 * write the new flag and leave the OLD-class name in place.
			 * RULING: regenerate the name for the new class server-side when
			 * no name is supplied with the flip.
			 */
			describe("isDefeater flips regenerate the name (fix round 2)", () => {
				it("flip-only: a plain claim flipped to isDefeater becomes CP<n>", async () => {
					const user = await createTestUser();
					const testCase = await createTestCase(user.id);
					const claim = await createTestElement(testCase.id, user.id, {
						elementType: "PROPERTY_CLAIM",
						name: "P1",
						isDefeater: false,
					});

					const { applyBatchUpdate } = await import(
						"@/lib/services/case-batch-update-service"
					);

					const changes: ElementChange[] = [
						{
							type: "update",
							elementId: claim.id,
							data: { isDefeater: true },
						},
					];

					const data = expectSuccess(
						await applyBatchUpdate(user.id, testCase.id, changes)
					);
					expect(data.summary.updated).toBe(1);

					const updated = await prisma.assuranceElement.findUnique({
						where: { id: claim.id },
					});
					expect(updated?.name).toBe("CP1");
					expect(updated?.isDefeater).toBe(true);
				});

				it("flip-only: a defeater flipped to plain becomes P<n>", async () => {
					const user = await createTestUser();
					const testCase = await createTestCase(user.id);
					const defeater = await createTestElement(testCase.id, user.id, {
						elementType: "PROPERTY_CLAIM",
						name: "CP1",
						isDefeater: true,
					});

					const { applyBatchUpdate } = await import(
						"@/lib/services/case-batch-update-service"
					);

					const changes: ElementChange[] = [
						{
							type: "update",
							elementId: defeater.id,
							data: { isDefeater: false },
						},
					];

					const data = expectSuccess(
						await applyBatchUpdate(user.id, testCase.id, changes)
					);
					expect(data.summary.updated).toBe(1);

					const updated = await prisma.assuranceElement.findUnique({
						where: { id: defeater.id },
					});
					expect(updated?.name).toBe("P1");
					expect(updated?.isDefeater).toBe(false);
				});

				it("flip + a valid name for the new class is accepted (no regeneration needed)", async () => {
					const user = await createTestUser();
					const testCase = await createTestCase(user.id);
					const claim = await createTestElement(testCase.id, user.id, {
						elementType: "PROPERTY_CLAIM",
						name: "P1",
						isDefeater: false,
					});

					const { applyBatchUpdate } = await import(
						"@/lib/services/case-batch-update-service"
					);

					const changes: ElementChange[] = [
						{
							type: "update",
							elementId: claim.id,
							data: { isDefeater: true, name: "CP1" },
						},
					];

					const data = expectSuccess(
						await applyBatchUpdate(user.id, testCase.id, changes)
					);
					expect(data.summary.updated).toBe(1);

					const updated = await prisma.assuranceElement.findUnique({
						where: { id: claim.id },
					});
					expect(updated?.name).toBe("CP1");
				});

				it("flip + the OLD class's name is rejected, leaving the element unchanged", async () => {
					const user = await createTestUser();
					const testCase = await createTestCase(user.id);
					const claim = await createTestElement(testCase.id, user.id, {
						elementType: "PROPERTY_CLAIM",
						name: "P1",
						isDefeater: false,
					});

					const { applyBatchUpdate } = await import(
						"@/lib/services/case-batch-update-service"
					);

					const changes: ElementChange[] = [
						{
							type: "update",
							elementId: claim.id,
							data: { isDefeater: true, name: "P1" },
						},
					];

					expectError(
						await applyBatchUpdate(user.id, testCase.id, changes),
						new RegExp(
							`Property Claim names must look like CP1 or CP1\\.1 \\(element ${claim.id}\\)`
						)
					);

					const unchanged = await prisma.assuranceElement.findUnique({
						where: { id: claim.id },
					});
					expect(unchanged?.name).toBe("P1");
					expect(unchanged?.isDefeater).toBe(false);
				});

				it("a no-op flip (same value re-sent) does not regenerate the name", async () => {
					const user = await createTestUser();
					const testCase = await createTestCase(user.id);
					const claim = await createTestElement(testCase.id, user.id, {
						elementType: "PROPERTY_CLAIM",
						name: "P1",
						isDefeater: false,
					});

					const { applyBatchUpdate } = await import(
						"@/lib/services/case-batch-update-service"
					);

					const changes: ElementChange[] = [
						{
							type: "update",
							elementId: claim.id,
							data: { isDefeater: false, description: "Unrelated change" },
						},
					];

					const data = expectSuccess(
						await applyBatchUpdate(user.id, testCase.id, changes)
					);
					expect(data.summary.updated).toBe(1);

					const updated = await prisma.assuranceElement.findUnique({
						where: { id: claim.id },
					});
					expect(updated?.name).toBe("P1");
				});

				it("a flip does not reuse the name of a defeater created earlier in the same batch", async () => {
					const user = await createTestUser();
					const testCase = await createTestCase(user.id);
					const claim = await createTestElement(testCase.id, user.id, {
						elementType: "PROPERTY_CLAIM",
						name: "P1",
						isDefeater: false,
					});

					const { applyBatchUpdate } = await import(
						"@/lib/services/case-batch-update-service"
					);

					const createdId = crypto.randomUUID();
					const changes: ElementChange[] = [
						{
							type: "create",
							elementId: createdId,
							parentId: null,
							data: {
								id: createdId,
								type: "PROPERTY_CLAIM",
								name: "CP1",
								description: "A defeater created in the same batch",
								inSandbox: false,
								isDefeater: true,
							},
						},
						{
							type: "update",
							elementId: claim.id,
							data: { isDefeater: true },
						},
					];

					expectSuccess(await applyBatchUpdate(user.id, testCase.id, changes));

					const created = await prisma.assuranceElement.findUniqueOrThrow({
						where: { id: createdId },
					});
					const flipped = await prisma.assuranceElement.findUniqueOrThrow({
						where: { id: claim.id },
					});
					expect(created.name).toBe("CP1");
					expect(flipped.name).toBe("CP2");
				});
			});
		});
	});
});
