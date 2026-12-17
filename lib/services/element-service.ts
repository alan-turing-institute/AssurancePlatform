import {
	type PatternMarkerChanges,
	patternMarkersForEdit,
	storedElementText,
} from "@/lib/case/placeholders";
import {
	isBeneathEvidenceRefused,
	ONLY_COUNTER_GOALS_BENEATH_EVIDENCE,
	parentTypeRefusal,
} from "@/lib/element-compatibility";
import { getCorePrefix } from "@/lib/element-names/prefix-registry";
import { toPrefix, toPrismaType } from "@/lib/element-types";
import { logger } from "@/lib/logger";
import { viewableCaseWhere } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import type { CaseKind } from "@/lib/schemas/case-export";
import type { ContextEntry } from "@/lib/schemas/context-entry";
import type {
	CreateElementSchemaOutput,
	UpdateElementSchemaOutput,
} from "@/lib/schemas/element";
import {
	fieldAppliesTo,
	fieldRequiredFor,
	validateElementName,
} from "@/lib/schemas/element-validation";
import { checkContextEntriesForElement } from "@/lib/services/context-entry-rules";
import { getEnabledPluginIdsForUser } from "@/lib/services/plugin-enablement-service";
import { transformToResponse } from "@/lib/transforms/element-response";
import {
	getDeletedDescendantIds,
	getDescendantIds,
	type TxClient,
} from "@/lib/utils/tree-traversal";
import type {
	AssertionStatus,
	PermissionLevel,
	Prisma,
	ElementType as PrismaElementType,
} from "@/src/generated/prisma";
import type { ServiceResult } from "@/types/service";

const log = logger.child({ component: "element-service" });

/** Bump the parent case's updatedAt so version checks (JSON editor 409) see element-level writes. */
async function touchCase(tx: TxClient, caseId: string): Promise<void> {
	await tx.assuranceCase.update({
		where: { id: caseId },
		data: { updatedAt: new Date() },
	});
}

/**
 * Takes a row lock on the case for the rest of the caller's transaction, so
 * writes that change a case's goals (and, later, its names) run one after
 * another and each re-checks its rules against what the last one left. Take it
 * before any other lock in the transaction; a caller that also locks a claim
 * takes the case first.
 */
export async function lockCaseForElementWrite(
	tx: TxClient,
	caseId: string
): Promise<void> {
	await tx.$queryRaw`SELECT id FROM assurance_cases WHERE id = ${caseId} FOR UPDATE`;
}

/**
 * Create element input — extends the Zod schema output with API-layer fields
 * that are not part of the validation schema (caseId, elementType, description aliases).
 */
export type CreateElementInput = CreateElementSchemaOutput & {
	caseId: string;
	elementType: string;
	shortDescription?: string;
	longDescription?: string;
};

/**
 * Update element input — derived directly from the Zod schema output.
 */
export type UpdateElementInput = UpdateElementSchemaOutput;

export interface ElementResponse {
	assertionStatus?: AssertionStatus | null;
	assumption?: string;
	assuranceCaseId: string;
	// Dangling-citation indicator: true when citedElementId was nullified
	// because the cited element was deleted/detached (see deleteElement /
	// detachElement below). Omitted (not false) when there is nothing to flag.
	citationDangling?: boolean;
	// Element-level citation (ADR 0004 D5) — AWAY_GOAL only
	citedElementId?: string | null;
	comments?: unknown[];
	context?: ContextEntry[];
	createdDate: string;
	// Dangling-defeat indicator: true when defeatsElementId was blanked because
	// the target is gone: not part of the same import (see
	// resolveImportedDefeatsElementId, case-import-service.ts), or deleted or
	// detached later (see nullifyDanglingDefeats). Omitted (not false) when
	// there is nothing to flag — mirrors citationDangling above.
	defeatsDangling?: boolean;
	// Dialogical reasoning (defeaters) — applies to every element type.
	defeatsElementId?: string | null;
	description: string;
	goalId?: string | null;
	id: string;
	inSandbox: boolean;
	// Dialogical reasoning (defeaters) — applies to every element type.
	isDefeater?: boolean;
	// Placeholder marker: the person using the case or pattern writes this
	// element. The hint is returned only with the marker.
	isPlaceholder?: boolean;
	justification?: string;
	level?: number;
	// Dangling-module-reference indicator: true when moduleReferenceId was
	// nullified because the imported target case doesn't exist in this
	// environment (see resolveImportedModuleReferenceId, case-import-
	// service.ts). Omitted (not false) when there is nothing to flag —
	// mirrors citationDangling/defeatsDangling above.
	moduleReferenceDangling?: boolean;
	// Module reference (MODULE/AWAY_GOAL only) — names the referenced case
	moduleReferenceId?: string | null;
	name: string;
	placeholderHint?: string;
	propertyClaimId?: string | string[] | null;
	strategyId?: string | null;
	type: string;
	URL?: string;
	urls?: string[];
}

/**
 * Validates user has permission to access/modify a case
 */
async function validateCaseAccess(
	userId: string,
	caseId: string,
	requiredLevel: PermissionLevel = "VIEW"
): Promise<boolean> {
	const { canAccessCase } = await import("@/lib/permissions");
	return canAccessCase({ userId, caseId }, requiredLevel);
}

/**
 * ADR 0004 D3 write rule: `assertionStatus` is author-declared and must
 * never be machine-overwritten. Case-level permission (`validateCaseAccess`)
 * is necessary but not sufficient — an integration's system user can hold a
 * genuine EDIT grant on a case (`grantIntegrationCaseAccess`) and would
 * otherwise pass that check identically to a human author. This is the
 * dedicated, defense-in-depth check that keeps the standard element
 * mutation path (`createElement`/`updateElement`) as the ONLY route that can
 * set the field, regardless of what future machine/plugin routes end up
 * calling into this service. Returns an error string (matching this
 * service's `ServiceResult` convention) when the acting user is a system
 * user; `undefined` when the write may proceed.
 */
async function guardAssertionStatusWrite(
	userId: string,
	knownIsSystemUser?: boolean,
	db: TxClient = prisma
): Promise<string | undefined> {
	const isSystemUser =
		knownIsSystemUser ?? (await isSystemUserPrincipal(userId, db));
	if (isSystemUser) {
		return "Permission denied: assertionStatus can only be set by a case author, not a machine or integration principal";
	}
	return;
}

/**
 * Whether the acting user is a system/machine (integration) principal.
 * Exported so batch-style callers that validate many changes for the same
 * userId (e.g. case-batch-update-service.ts) can resolve this once per
 * batch and pass it into `enforceAssertionStatusRules` via
 * `knownIsSystemUser`, instead of re-querying it once per changed element.
 */
export async function isSystemUserPrincipal(
	userId: string,
	db: TxClient = prisma
): Promise<boolean> {
	const actor = await db.user.findUnique({
		where: { id: userId },
		select: { isSystemUser: true },
	});
	return Boolean(actor?.isSystemUser);
}

/**
 * ADR 0004 D5: `citedElementId` is applicable to AWAY_GOAL only. On create,
 * the elementType is always known and the Prisma extension's
 * `cleanElementDataForType` (lib/prisma.ts) would silently strip an
 * inapplicable value anyway — but a silent drop is a worse UX than an
 * explicit rejection, so this is checked here too for a consistent error on
 * both routes. On update, `buildUpdateData` never puts `elementType` in the
 * Prisma payload, so the extension's cleaning step is a no-op there — this
 * check is the ONLY enforcement point on the update path.
 */
function rejectCitedElementIdIfNotApplicable(
	elementType: string,
	citedElementId: string | null | undefined
): string | undefined {
	if (citedElementId === undefined) {
		return;
	}
	if (!fieldAppliesTo("citedElementId", elementType)) {
		return "citedElementId is only applicable to AWAY_GOAL elements";
	}
	return;
}

/**
 * AS_CITED is reserved: it arrives only through import and is never
 * author-declared. This is a value constraint (applies to every acting
 * principal, including a genuine human author), so it is checked
 * independently of `guardAssertionStatusWrite`, which is a principal
 * constraint.
 */
function rejectDeclaredAsCited(
	status: AssertionStatus | null | undefined
): string | undefined {
	if (status === "AS_CITED") {
		return "assertionStatus cannot be set to AS_CITED: it is reserved for imported cases, not author-declared";
	}
	return;
}

/** The one answer for a cited element that is missing, outside its case or in a case the editor cannot view. */
const CITED_ELEMENT_NOT_FOUND =
	"citedElementId must reference an existing element";

/**
 * ADR 0004 D5: `citedElementId` must reference an existing, non-deleted
 * element that belongs to the case `moduleReferenceId` names, and an
 * element cannot cite itself. `ownElementId` is only available (and only
 * checked) on update — a not-yet-created element has no id to collide with.
 *
 * The case-membership check (security fix, review round 1): without it, an
 * AWAY_GOAL's `citedElementId` was only checked for existence and
 * self-reference — a direct API/server-action call could cite ANY element
 * system-wide, regardless of the case `moduleReferenceId` claims to cite
 * from, and `buildCitationContext` (`case-fetch-service.ts`) would then
 * resolve and display that element's name to every viewer of this case,
 * leaking the existence and name of private elements. Returns the same
 * "must reference an existing element" message as the not-found case —
 * matching this file's anti-enumeration convention (mirrors
 * `validateDefeatsElementId`'s same-case scoping below, except citation is
 * cross-case by design, so the case checked is the *cited* one, not the
 * element's own).
 *
 * A citation requires a case (security fix, review round 3): the case-
 * membership check above used `moduleReferenceId && target.caseId !==
 * moduleReferenceId`, so a null/undefined `moduleReferenceId` short-
 * circuited the `&&` and skipped the check entirely — `updateElementSchema`
 * allows `moduleReferenceId: null` (clearing it), so `PUT { moduleReferenceId:
 * null, citedElementId: <any element in any case> }` was accepted outright,
 * the same leak as round 1 through a different route. `citedElementId` with
 * no effective `moduleReferenceId` is now rejected unconditionally, and the
 * case-membership comparison below always runs rather than being gated on
 * `moduleReferenceId` being truthy.
 *
 * Exported (TEA — citation integrity follow-up, 2026-09-16): this is the ONE
 * rule "an away goal's citedElementId belongs to the case its
 * moduleReferenceId names" — case-batch-update-service.ts's
 * validateModuleReferenceChanges (moduleReferenceId changing alone must not
 * orphan an existing citedElementId, JSON-editor path) and case-import-
 * service.ts's resolveImportedCitedElementId (same rule, non-rejecting
 * degrade instead of reject) both call this directly instead of
 * re-implementing the query.
 */
export async function validateCitedElementId(
	citedElementId: string | null | undefined,
	moduleReferenceId: string | null | undefined,
	ownElementId?: string,
	db: TxClient = prisma
): Promise<string | undefined> {
	if (!citedElementId) {
		return;
	}
	if (ownElementId && citedElementId === ownElementId) {
		return "citedElementId cannot reference the element itself";
	}
	if (!moduleReferenceId) {
		return CITED_ELEMENT_NOT_FOUND;
	}
	const target = await db.assuranceElement.findFirst({
		where: { id: citedElementId, deletedAt: null },
		select: { id: true, caseId: true },
	});
	if (!target || target.caseId !== moduleReferenceId) {
		return CITED_ELEMENT_NOT_FOUND;
	}
	return;
}

/**
 * An update that sets or changes the cited element while leaving the case
 * reference as it is is accepted only if the editor can view that case. A
 * cited element in a case the editor cannot view gets the same answer as an
 * element that does not exist. An update that changes the case reference to
 * another value is not checked here: the new reference is already accepted
 * only to a case the editor can view. A citation left as it is is not checked.
 */
async function enforceCitationInViewableCase(
	existing: { citedElementId: string | null; moduleReferenceId: string | null },
	input: UpdateElementInput,
	userId: string
): Promise<string | undefined> {
	const citationChanged =
		Boolean(input.citedElementId) &&
		input.citedElementId !== existing.citedElementId;
	const referenceChanged =
		input.moduleReferenceId !== undefined &&
		input.moduleReferenceId !== existing.moduleReferenceId;
	if (!citationChanged || referenceChanged) {
		return;
	}
	const unviewable = await validateModuleReferenceId(
		existing.moduleReferenceId,
		userId
	);
	return unviewable ? CITED_ELEMENT_NOT_FOUND : undefined;
}

/**
 * ADR 0004 D5: runs both citedElementId guards (applicability, then
 * existence/self-citation/case-membership) in the order createElement and
 * updateElement both need — extracted so the checks live in exactly one
 * place instead of being duplicated verbatim at each call site.
 * `moduleReferenceId` is the EFFECTIVE value (input override, falling back
 * to the existing element's value on update) — see
 * `validateUpdateElementFields`'s call site. `ownElementId` is only
 * meaningful on update (see validateCitedElementId above).
 */
async function enforceCitedElementIdRules(
	elementType: string,
	citedElementId: string | null | undefined,
	moduleReferenceId: string | null | undefined,
	ownElementId?: string,
	db: TxClient = prisma
): Promise<string | undefined> {
	if (citedElementId === undefined) {
		return;
	}
	const applicabilityError = rejectCitedElementIdIfNotApplicable(
		elementType,
		citedElementId
	);
	if (applicabilityError) {
		return applicabilityError;
	}
	return await validateCitedElementId(
		citedElementId,
		moduleReferenceId,
		ownElementId,
		db
	);
}

/**
 * Dialogical reasoning (defeaters): `defeatsElementId` applies to every
 * element type (unlike `citedElementId`, which is AWAY_GOAL-only and
 * deliberately cross-case per ADR 0004 D5) and, unlike citations, must stay
 * inside the case it is written from — this is a same-case FK, not a
 * cross-case reference. Parity with the batch endpoint's ownership check
 * (`validateElementOwnership` in case-batch-update-service.ts): target must
 * exist, be non-deleted, and belong to `caseId`; on update it additionally
 * cannot be the element itself. The existence and case-membership checks are
 * combined into a single query (`caseId` in the `where`) so a foreign-case
 * id and a nonexistent id are indistinguishable in the response — matching
 * `validateCitedElementId`'s anti-enumeration shape, just scoped to the case
 * instead of scoped to nothing.
 */
async function validateDefeatsElementId(
	caseId: string,
	defeatsElementId: string | null | undefined,
	ownElementId?: string,
	db: TxClient = prisma
): Promise<string | undefined> {
	if (!defeatsElementId) {
		return;
	}
	if (ownElementId && defeatsElementId === ownElementId) {
		return "defeatsElementId cannot reference the element itself";
	}
	const target = await db.assuranceElement.findFirst({
		where: { id: defeatsElementId, deletedAt: null, caseId },
		select: { id: true },
	});
	if (!target) {
		return "defeatsElementId must reference an existing element in this case";
	}
	return;
}

/**
 * Runs the defeatsElementId guard in the order createElement and
 * updateElement both need. Only one check today (no applicability
 * restriction — `fieldAppliesTo("defeatsElementId", ...)` is true for every
 * element type — so this is a thin wrapper today, kept for symmetry with
 * `enforceCitedElementIdRules`/`enforceModuleReferenceIdRules` and as the
 * single extension point if a future applicability rule is added.
 */
async function enforceDefeatsElementIdRules(
	caseId: string,
	defeatsElementId: string | null | undefined,
	ownElementId?: string,
	db: TxClient = prisma
): Promise<string | undefined> {
	if (defeatsElementId === undefined) {
		return;
	}
	return await validateDefeatsElementId(
		caseId,
		defeatsElementId,
		ownElementId,
		db
	);
}

/**
 * `parentId` must reference an existing, non-deleted element in the SAME
 * case (`caseId`). This is the create-path counterpart to `updateElement`'s
 * existing new-parent check (~line 960 below) — that check already scopes a
 * parent CHANGE to the same case; this closes the equivalent gap on
 * CREATE, where `parentId` was previously written straight into the
 * `AssuranceElement.create` call (and, for EVIDENCE, into `EvidenceLink`)
 * with no case-membership check at all. Found during the element-service.ts
 * unscoped-reference audit (TEA — Element-service reference integrity).
 * Same anti-enumeration shape as `validateDefeatsElementId`: existence and
 * case-membership are one query, so a foreign-case id and a nonexistent id
 * both come back "not found".
 */
async function validateParentIdInCase(
	caseId: string,
	parentId: string,
	child: { elementType: string; isDefeater?: boolean | null },
	db: TxClient = prisma
): Promise<string | undefined> {
	const parent = await db.assuranceElement.findFirst({
		where: { id: parentId, deletedAt: null, caseId },
		select: { elementType: true },
	});
	if (!parent) {
		return "Parent element not found";
	}
	return parentTypeRefusal(child, parent.elementType);
}

/**
 * The element types kept from the previous platform. Existing ones stay; no new
 * one can be created.
 */
const RETIRED_ELEMENT_TYPES: ReadonlySet<string> = new Set([
	"CONTEXT",
	"JUSTIFICATION",
	"ASSUMPTION",
	"CONTRACT",
]);

/** The refusal for creating an element of a retired type, or undefined for any other type. */
export function retiredElementTypeRefusal(
	elementType: string
): string | undefined {
	return RETIRED_ELEMENT_TYPES.has(elementType)
		? `Unknown element type '${elementType}': it can no longer be created`
		: undefined;
}

/**
 * The refusal when attach puts an element beneath a parent of the given type.
 * An element of a retired type has no place in the parent-type table, so it
 * keeps only the rules that hold for every element: nothing but a counter-goal
 * hangs from evidence, and away goals and modules are leaves.
 */
function attachParentRefusal(
	child: { elementType: string; isDefeater?: boolean | null },
	parentType: string
): string | undefined {
	if (!RETIRED_ELEMENT_TYPES.has(child.elementType)) {
		return parentTypeRefusal(child, parentType);
	}
	if (isBeneathEvidenceRefused(child, parentType)) {
		return ONLY_COUNTER_GOALS_BENEATH_EVIDENCE;
	}
	if (parentType === "AWAY_GOAL" || parentType === "MODULE") {
		return "parentId cannot be an away goal or a module";
	}
	return;
}

/** Whether a field value written by an update says something (an empty one does not). */
function carriesValue(value: unknown): boolean {
	if (typeof value === "string") {
		return value.trim() !== "";
	}
	if (Array.isArray(value)) {
		return value.length > 0;
	}
	return value !== null && value !== undefined;
}

/**
 * The first type-specific text field an update or a create fills in that does not belong
 * to the element's type (an assumption on a piece of evidence, a link on a
 * claim), or undefined. Empty values pass: an undo, a form that sends every
 * field, or an older row may carry them, and an empty value changes nothing
 * the type could not hold.
 */
export function rejectFieldsNotApplicable(
	elementType: string,
	input: {
		assumption?: string | null;
		context?: unknown[];
		justification?: string | null;
		url?: string | null;
		URL?: string | null;
		urls?: string[];
	}
): string | undefined {
	const written: [string, string, unknown][] = [
		["assumption", "assumption", input.assumption],
		["justification", "justification", input.justification],
		["context", "context", input.context],
		["url", "url", input.url],
		["url", "URL", input.URL],
		["urls", "urls", input.urls],
	];
	const misplaced = written.find(
		([rule, , value]) =>
			carriesValue(value) && !fieldAppliesTo(rule, elementType)
	);
	return misplaced
		? `${misplaced[1]} is not applicable to ${elementType} elements`
		: undefined;
}

/**
 * `moduleReferenceId` is applicable to MODULE and AWAY_GOAL only
 * (FIELD_APPLICABILITY, lib/schemas/element-validation.ts). Checked whenever
 * the field is explicitly present in the input, mirroring
 * `rejectCitedElementIdIfNotApplicable` above — a silent drop is a worse UX
 * than an explicit rejection, and the single-element route has no
 * discriminated-union schema (unlike the batch path's AwayGoalSchema/
 * ModuleSchema) to lean on for this.
 */
function rejectModuleReferenceIdIfNotApplicable(
	elementType: string,
	moduleReferenceId: string | null | undefined
): string | undefined {
	if (moduleReferenceId === undefined) {
		return;
	}
	if (!fieldAppliesTo("moduleReferenceId", elementType)) {
		return "moduleReferenceId is only applicable to MODULE and AWAY_GOAL elements";
	}
	return;
}

/**
 * `moduleReferenceId` is required for MODULE and AWAY_GOAL on create
 * (REQUIRED_FIELDS, lib/schemas/element-validation.ts — the same rule the
 * batch path enforces via AwayGoalSchema/ModuleSchema's non-optional
 * `z.string().uuid()`). Create-only: the batch UPDATE path
 * (case-batch-update-service.ts) allows changing/clearing the field without
 * a requiredness guard, so `updateElement` below does not call this.
 */
function rejectMissingModuleReferenceId(
	elementType: string,
	moduleReferenceId: string | null | undefined
): string | undefined {
	if (!fieldRequiredFor("moduleReferenceId", elementType)) {
		return;
	}
	if (!moduleReferenceId) {
		return "moduleReferenceId is required for MODULE and AWAY_GOAL elements";
	}
	return;
}

/**
 * `moduleReferenceId` is accepted only when it names a case the editor
 * (`viewerId`) can view. A case that does not exist, one in the bin and one
 * the editor cannot view all get the same answer, so the check does not
 * reveal which case ids exist. Any string, including an empty one, is a
 * reference to check; only `null` or an absent value names no case. Exported
 * so the batch path applies the same rule to the references it writes.
 */
export async function validateModuleReferenceId(
	moduleReferenceId: string | null | undefined,
	viewerId: string,
	db: TxClient = prisma
): Promise<string | undefined> {
	if (moduleReferenceId === null || moduleReferenceId === undefined) {
		return;
	}
	const target = await db.assuranceCase.findFirst({
		where: { id: moduleReferenceId, AND: [viewableCaseWhere(viewerId)] },
		select: { id: true },
	});
	if (!target) {
		return "moduleReferenceId must reference a case you can view";
	}
	return;
}

/**
 * Runs the moduleReferenceId guards (applicability, then — create only —
 * requiredness, then access) in the order createElement and updateElement
 * both need. Mirrors `enforceCitedElementIdRules`'s extraction rationale.
 *
 * Only a reference that is newly set or changed is checked for access:
 * `current` is the value the element holds now (an update), and a request
 * that leaves it as it is passes, so an element whose case was cited by a
 * collaborator who can view it stays editable by one who cannot.
 */
async function enforceModuleReferenceIdRules(
	elementType: string,
	moduleReferenceId: string | null | undefined,
	options: {
		current?: string | null;
		requireOnCreate: boolean;
		viewerId: string;
	},
	db: TxClient = prisma
): Promise<string | undefined> {
	const applicabilityError = rejectModuleReferenceIdIfNotApplicable(
		elementType,
		moduleReferenceId
	);
	if (applicabilityError) {
		return applicabilityError;
	}
	if (options.requireOnCreate) {
		const requiredError = rejectMissingModuleReferenceId(
			elementType,
			moduleReferenceId
		);
		if (requiredError) {
			return requiredError;
		}
	}
	if (moduleReferenceId === options.current) {
		return;
	}
	return await validateModuleReferenceId(
		moduleReferenceId,
		options.viewerId,
		db
	);
}

/**
 * ADR 0004 D3: runs both assertionStatus write guards (value constraint via
 * `rejectDeclaredAsCited`, then principal constraint via
 * `guardAssertionStatusWrite`) in the order createElement and updateElement
 * both need — extracted so the checks live in exactly one place instead of
 * being duplicated verbatim at each call site (mirrors
 * `enforceCitedElementIdRules` above, and keeps both mutation paths under
 * the cognitive-complexity budget). Exported so other write surfaces that
 * must obey the same D3 rule (currently: case-batch-update-service.ts) can
 * reuse it rather than re-implementing the principal/value checks.
 *
 * `knownIsSystemUser` lets a batch caller resolve the principal check once
 * for the whole batch (constant per userId) instead of once per element —
 * see `isSystemUserPrincipal`.
 */
export async function enforceAssertionStatusRules(
	assertionStatus: AssertionStatus | null | undefined,
	userId: string,
	knownIsSystemUser?: boolean,
	db: TxClient = prisma
): Promise<string | undefined> {
	if (assertionStatus === undefined) {
		return;
	}
	const citedError = rejectDeclaredAsCited(assertionStatus);
	if (citedError) {
		return citedError;
	}
	return await guardAssertionStatusWrite(userId, knownIsSystemUser, db);
}

/**
 * Resolves parent ID from input.
 * Returns undefined if no parent field is specified (to distinguish from explicitly setting null).
 */
function resolveParentId(
	input: CreateElementInput | UpdateElementInput
): string | null | undefined {
	// Direct parentId takes precedence - return exactly what's provided (including null)
	if ("parentId" in input && input.parentId !== undefined) {
		return input.parentId;
	}

	// Return undefined to indicate no parent field was specified
	// (different from null which means explicitly clearing the parent)
	return;
}

/**
 * Resolves URLs from input, handling both legacy single URL and new array format.
 * Returns both the legacy url field and the urls array for backward compatibility.
 */
function resolveUrls(input: CreateElementInput | UpdateElementInput): {
	url: string | null;
	urls: string[];
} {
	const legacyUrl = input.url || input.URL;

	if (input.urls && input.urls.length > 0) {
		return { url: input.urls[0] ?? null, urls: input.urls };
	}
	if (legacyUrl) {
		return { url: legacyUrl, urls: [legacyUrl] };
	}
	return { url: null, urls: [] };
}

/**
 * Applies URL updates to the update data object if any URL fields are provided.
 */
function applyUrlUpdates(
	input: UpdateElementInput,
	updateData: Record<string, unknown>
): void {
	if (input.urls !== undefined) {
		updateData.urls = input.urls;
		updateData.url = input.urls.length > 0 ? input.urls[0] : null;
	} else if (input.url !== undefined || input.URL !== undefined) {
		const singleUrl = input.url ?? input.URL;
		updateData.url = singleUrl;
		updateData.urls = singleUrl ? [singleUrl] : [];
	}
}

type ParentInfoForNaming = {
	name: string | null;
	elementType: string;
	isDefeater?: boolean;
} | null;

/**
 * Returns the identifier `<prefix><n>` for the lowest `n` at or above `startAt`
 * that no element in the case carries, deleted ones included (so a restore
 * never meets a repeat), and that is not in `alsoTaken` (names given earlier in
 * the same write).
 *
 * The tallies in the namers count live siblings of one kind, and the kinds
 * differ by branch: direct children, children through a strategy, claims under
 * a parent whose own name is not a well-formed identifier. The tally alone can
 * therefore name two elements alike, and a deleted element's number would come
 * round again. Skipping the names in use keeps every generated identifier
 * unique, and leaves the tally's own choice untouched whenever it is free.
 */
async function nextFreeName(
	caseId: string,
	prefix: string,
	startAt: number,
	db: TxClient,
	alsoTaken?: ReadonlySet<string>
): Promise<string> {
	const named = await db.assuranceElement.findMany({
		where: { caseId, name: { startsWith: prefix } },
		select: { name: true },
	});
	const inUse = new Set(named.map((element) => element.name));
	let next = startAt;
	while (inUse.has(`${prefix}${next}`) || alsoTaken?.has(`${prefix}${next}`)) {
		next += 1;
	}
	return `${prefix}${next}`;
}

/**
 * Names a DEFEATER property claim (Chris's ruling, 2026-09-15 — D8 of ADR
 * 0005, "TEA — Defeater identifiers follow GSN"). Two cases:
 * - Nested under ANOTHER defeater property claim (a counter to a counter,
 *   GSN §1:6.3.8): hierarchical off the parent defeater's own name (CP1.1),
 *   counted within the defeater siblings only.
 * - Every other defeater property claim (attacking a goal, strategy, or a
 *   PLAIN property claim — the "add defeater" menu creates the defeater as
 *   a child of the element it attacks, so its parent is not itself a
 *   defeater): flat, case-wide sequential (CP1, CP2...), regardless of tree
 *   depth — a defeater is a rival claim, not a sub-claim, of what it
 *   attacks. The case-wide count excludes defeaters nested under another
 *   defeater (counted by the first branch instead) via a relation filter
 *   rather than `level` — a defeater's `level` still reflects tree depth
 *   from its attack target, not its position in the flat CP-sequence.
 */
async function generateDefeaterPropertyClaimName(
	caseId: string,
	parentId: string | null,
	parentInfo: ParentInfoForNaming,
	prefix: string,
	db: TxClient,
	alsoTaken?: ReadonlySet<string>
): Promise<string> {
	if (
		parentInfo?.elementType === "PROPERTY_CLAIM" &&
		parentInfo.isDefeater &&
		parentInfo.name &&
		validateElementName(
			parentInfo.elementType,
			parentInfo.name,
			[],
			parentInfo.isDefeater
		).valid
	) {
		const siblingCount = await db.assuranceElement.count({
			where: {
				parentId,
				elementType: "PROPERTY_CLAIM",
				isDefeater: true,
				deletedAt: null,
			},
		});
		return await nextFreeName(
			caseId,
			`${parentInfo.name}.`,
			siblingCount + 1,
			db,
			alsoTaken
		);
	}

	const caseWideCount = await db.assuranceElement.count({
		where: {
			caseId,
			elementType: "PROPERTY_CLAIM",
			isDefeater: true,
			deletedAt: null,
			NOT: { parent: { elementType: "PROPERTY_CLAIM", isDefeater: true } },
		},
	});
	return await nextFreeName(caseId, prefix, caseWideCount + 1, db, alsoTaken);
}

/**
 * Names a PLAIN (non-defeater) property claim.
 *
 * - Plain property claims with a PLAIN property-claim parent: hierarchical
 *   (P1.1, P1.1.1).
 * - Plain property claims under a strategy: transparent numbering — if the
 *   strategy's parent is a PLAIN property claim, numbered as a child of
 *   that ancestor claim; if the strategy's parent is a goal, or a
 *   defeater property claim, falls through to flat top-level numbering.
 * - Every other plain property claim — top-level (under strategy/goal),
 *   OR an ordinary child of a DEFEATER property claim (Chris's ruling, fix
 *   round 1, 2026-09-15): an ordinary child of a defeater is an ordinary
 *   element and takes the next flat plain number — it cannot dot-continue
 *   a C-prefixed name; only defeater-under-defeater dot-continues (see
 *   `generateDefeaterPropertyClaimName`). Counted via a relation filter
 *   rather than `level` — a plain child of a defeater gets `level =
 *   parent.level + 1` from `calculateLevelFromParentChain` (unrelated to
 *   naming), so `level` no longer reliably marks "top of the flat
 *   sequence" once a defeater can sit in the parent chain.
 */
async function generatePlainPropertyClaimName(
	caseId: string,
	parentId: string | null,
	parentInfo: ParentInfoForNaming,
	prefix: string,
	db: TxClient,
	alsoTaken?: ReadonlySet<string>
): Promise<string> {
	if (
		parentInfo?.elementType === "PROPERTY_CLAIM" &&
		!parentInfo.isDefeater &&
		parentInfo.name &&
		validateElementName(
			parentInfo.elementType,
			parentInfo.name,
			[],
			parentInfo.isDefeater
		).valid
	) {
		const siblingCount = await db.assuranceElement.count({
			where: {
				parentId,
				elementType: "PROPERTY_CLAIM",
				isDefeater: false,
				deletedAt: null,
			},
		});
		return await nextFreeName(
			caseId,
			`${parentInfo.name}.`,
			siblingCount + 1,
			db,
			alsoTaken
		);
	}

	if (parentId && parentInfo?.elementType === "STRATEGY") {
		// Look up the strategy's parent (one hop — strategies can't be under other strategies)
		const grandparent = await db.assuranceElement.findFirst({
			where: { id: parentId, deletedAt: null },
			select: { parentId: true },
		});

		if (grandparent?.parentId) {
			const ancestor = await db.assuranceElement.findFirst({
				where: { id: grandparent.parentId, deletedAt: null },
				select: {
					elementType: true,
					name: true,
					level: true,
					isDefeater: true,
				},
			});

			if (
				ancestor?.elementType === "PROPERTY_CLAIM" &&
				!ancestor.isDefeater &&
				ancestor.name &&
				validateElementName(ancestor.elementType, ancestor.name).valid
			) {
				const strategyChildren = await db.assuranceElement.findMany({
					where: {
						parentId: grandparent.parentId,
						elementType: "STRATEGY",
						deletedAt: null,
					},
					select: { id: true },
				});
				const effectiveParentIds = [
					grandparent.parentId,
					...strategyChildren.map((s) => s.id),
				];

				const siblingCount = await db.assuranceElement.count({
					where: {
						parentId: { in: effectiveParentIds },
						elementType: "PROPERTY_CLAIM",
						isDefeater: false,
						deletedAt: null,
					},
				});
				return await nextFreeName(
					caseId,
					`${ancestor.name}.`,
					siblingCount + 1,
					db,
					alsoTaken
				);
			}
		}
		// Strategy is under a goal, or under a defeater property claim —
		// fall through to flat top-level numbering.
	}

	// Flat, case-wide plain property claim: covers top-level claims under a
	// strategy/goal AND an ordinary child of a defeater property claim.
	// Excludes anything that dot-continues instead — not just a DIRECT
	// plain-property-claim parent (the first branch above) but also the
	// STRATEGY-TRANSPARENT case (round-2 regression, vincent, 2026-09-15):
	// a claim whose literal parent is a STRATEGY, but that strategy's OWN
	// parent is a plain property claim, dot-continues too (the
	// strategy-transparent branch above) — its direct parent isn't a
	// PROPERTY_CLAIM at all, so a direct-parent-only filter missed it and
	// counted it into the flat tally (e.g. "P3" where "P2" was correct,
	// once a strategy-transparent claim already existed). Mirrors the
	// branch decision one hop further, via a nested self-relation filter,
	// instead of `level` — see the round-1 note on why `level` can't be
	// used here once a defeater can sit in the parent chain. A claim under a
	// parent whose name is malformed is named flat but is not in this tally,
	// so the number is moved past any name already taken.
	const caseWideCount = await db.assuranceElement.count({
		where: {
			caseId,
			elementType: "PROPERTY_CLAIM",
			isDefeater: false,
			deletedAt: null,
			NOT: {
				OR: [
					{ parent: { elementType: "PROPERTY_CLAIM", isDefeater: false } },
					{
						parent: {
							elementType: "STRATEGY",
							parent: { elementType: "PROPERTY_CLAIM", isDefeater: false },
						},
					},
				],
			},
		},
	});
	return await nextFreeName(caseId, prefix, caseWideCount + 1, db, alsoTaken);
}

/**
 * Generates an element name based on type, hierarchy, and (Chris's ruling,
 * 2026-09-15) whether the element is a defeater — see D8 of ADR 0005 and
 * "TEA — Defeater identifiers follow GSN". Naming class = (elementType,
 * isDefeater): a defeater's prefix is "C" + the type's own prefix (CP1,
 * CG1, CE1), counted as its OWN sequence, independent of the plain P/G/E
 * sequences — see `generateDefeaterPropertyClaimName` /
 * `generatePlainPropertyClaimName` for the property-claim rules, which are
 * the only element type with hierarchical (dotted) numbering.
 *
 * For every other element type: case-wide sequential by (type, isDefeater)
 * class (G1/CG1, S1/CS1, E1/CE1, C1/CC1...).
 *
 * Time complexity: O(1) DB query (indexed on caseId/elementType)
 * Space complexity: O(1) - only stores count
 */
async function generateElementName(
	elementType: string,
	caseId: string,
	parentId: string | null,
	parentInfo: ParentInfoForNaming,
	isDefeater: boolean,
	db: TxClient = prisma,
	alsoTaken?: ReadonlySet<string>
): Promise<string> {
	const prefix = toPrefix(elementType, isDefeater);

	if (elementType === "PROPERTY_CLAIM") {
		return isDefeater
			? await generateDefeaterPropertyClaimName(
					caseId,
					parentId,
					parentInfo,
					prefix,
					db,
					alsoTaken
				)
			: await generatePlainPropertyClaimName(
					caseId,
					parentId,
					parentInfo,
					prefix,
					db,
					alsoTaken
				);
	}

	// All other element types (Strategy, Evidence, Context, ...) - count
	// case-wide within the (type, isDefeater) class. This ensures unique
	// identifiers across the entire case (S1, S2, E1, E2, C1, C2... and,
	// independently, CS1, CE1, CC1...).
	const caseWideCount = await db.assuranceElement.count({
		where: {
			caseId,
			elementType: elementType as PrismaElementType,
			isDefeater,
			deletedAt: null,
		},
	});
	return await nextFreeName(caseId, prefix, caseWideCount + 1, db, alsoTaken);
}

/**
 * Minimal {level, elementType} shape needed to decide a PROPERTY_CLAIM
 * child's level from a parent or grandparent row. Shared between the
 * single-element create path here and the batch/JSON-editor path
 * (case-batch-update-service.ts) so both compute levels the same way.
 */
export interface LevelRuleParentInfo {
	elementType: string;
	level: number | null;
}

/**
 * Single source of truth for the property-claim level rule: a PROPERTY_CLAIM
 * parent yields parent.level+1 (defaulting an unset parent level to 1); a
 * STRATEGY parent whose OWN parent is a PROPERTY_CLAIM is transparent —
 * strategies don't carry a level themselves, so the child's level is derived
 * from that grandparent instead (grandparent.level+1); anything else
 * (including an unresolvable parent) yields 1. Takes pre-fetched info only —
 * no DB calls, so both the single-element and batch paths can call it after
 * their own (very different) fetch strategies.
 */
export function calculateLevelFromParentChain(
	parentInfo: LevelRuleParentInfo | null | undefined,
	grandparentInfo: LevelRuleParentInfo | null | undefined
): number {
	if (parentInfo?.elementType === "PROPERTY_CLAIM") {
		return (parentInfo.level ?? 1) + 1;
	}
	if (
		parentInfo?.elementType === "STRATEGY" &&
		grandparentInfo?.elementType === "PROPERTY_CLAIM"
	) {
		return (grandparentInfo.level ?? 1) + 1;
	}
	return 1;
}

/**
 * Calculates level for property claims and retrieves parent info.
 *
 * Strategies are transparent: if the parent is a strategy whose parent is a
 * property claim, the level is derived from that ancestor claim (one hop up).
 * The rule itself lives in `calculateLevelFromParentChain`; this function
 * only owns the fetching (parent, then grandparent if needed).
 */
async function calculatePropertyClaimLevel(
	parentId: string,
	db: TxClient = prisma
): Promise<{
	level: number;
	parentInfo: { name: string | null; elementType: string; isDefeater: boolean };
}> {
	const parent = await db.assuranceElement.findFirst({
		where: { id: parentId, deletedAt: null },
		select: {
			level: true,
			elementType: true,
			name: true,
			parentId: true,
			isDefeater: true,
		},
	});

	const parentInfo = parent as {
		name: string | null;
		elementType: string;
		level?: number | null;
		parentId?: string | null;
		isDefeater: boolean;
	};

	let grandparentInfo: LevelRuleParentInfo | undefined;
	if (parentInfo?.elementType === "STRATEGY" && parentInfo.parentId) {
		const grandparent = await db.assuranceElement.findFirst({
			where: { id: parentInfo.parentId, deletedAt: null },
			select: { level: true, elementType: true, name: true },
		});
		grandparentInfo = grandparent ?? undefined;
	}

	const level = calculateLevelFromParentChain(
		parentInfo
			? { elementType: parentInfo.elementType, level: parentInfo.level ?? null }
			: undefined,
		grandparentInfo
	);

	return { level, parentInfo };
}

/**
 * Regenerates an element's name for a NEW `isDefeater` value (Chris's
 * ruling, fix round 1, 2026-09-15 — "identifiers are always set by the
 * app"): when `isDefeater` changes and the request doesn't also supply a
 * name, the old-class name would otherwise be left in place unchanged
 * (`enforceElementNameFormat` no-ops on a missing name) — a name the
 * validator now rejects for the new class. References are by UUID, so
 * renaming here is safe; the caller writes the returned name into
 * `updateData.name`. Reuses `generateElementName`'s own class rules
 * (`PROPERTY_CLAIM` fetches fresh parent info for the hierarchical/flat
 * decision; every other type doesn't need it). Exported for
 * case-batch-update-service.ts's own isDefeater-flip handling — the two
 * mutation paths share this rule rather than each re-implementing it.
 */
export async function regenerateNameForIsDefeaterChange(
	elementType: PrismaElementType,
	caseId: string,
	parentId: string | null,
	isDefeater: boolean,
	alsoTaken?: ReadonlySet<string>,
	db: TxClient = prisma
): Promise<string> {
	const { parentInfo } =
		elementType === "PROPERTY_CLAIM" && parentId
			? await calculatePropertyClaimLevel(parentId, db)
			: { parentInfo: null };
	return generateElementName(
		elementType,
		caseId,
		parentId,
		parentInfo,
		isDefeater,
		db,
		alsoTaken
	);
}

/**
 * A goal defeater (counter-goal) hangs from the element it challenges or
 * supports, so it is refused without a parent: a parentless goal is a root, and
 * a case has exactly one root goal.
 */
export const GOAL_DEFEATER_NEEDS_PARENT =
	"parentId is required for a goal defeater";

/** A case has one ordinary goal; counter-goals are not counted. */
export const ONE_GOAL_PER_CASE = "A case can only have one goal claim";

/** The top goal is the root of the case, so it never takes a parent. */
export const TOP_GOAL_NEEDS_NO_PARENT =
	"parentId cannot be set on the top goal; only a counter-goal has a parent";

/** The top goal is the root of the case, so it cannot be moved to the side area. */
const TOP_GOAL_CANNOT_BE_DETACHED = "The top goal cannot be detached";

/**
 * Checks if a case already has a live, non-defeater goal element, leaving out
 * the element given as `exceptElementId` (the goal being changed).
 */
async function caseHasGoal(
	caseId: string,
	db: TxClient = prisma,
	exceptElementId?: string
): Promise<boolean> {
	const existingGoal = await db.assuranceElement.findFirst({
		where: {
			caseId,
			elementType: "GOAL",
			isDefeater: false,
			deletedAt: null,
			...(exceptElementId ? { id: { not: exceptElementId } } : {}),
		},
		select: { id: true },
	});
	return !!existingGoal;
}

/**
 * Creates an evidence link between an evidence element and a claim.
 */
async function createEvidenceLink(
	tx: TxClient,
	evidenceId: string,
	claimId: string
): Promise<void> {
	await tx.evidenceLink.create({
		data: {
			evidenceId,
			claimId,
		},
	});
}

/**
 * Resolves description from input fields with priority order.
 */
function resolveDescription(input: CreateElementInput): string {
	return (
		input.description || input.shortDescription || input.longDescription || ""
	);
}

/**
 * Writes the element, its evidence link when it has one, and the case's
 * `updatedAt`, all through the caller's transaction.
 */
async function createElementInDatabase(
	tx: TxClient,
	input: CreateElementInput,
	caseId: string,
	elementType: string,
	elementName: string,
	effectiveParentId: string | null | undefined,
	level: number | undefined,
	userId: string,
	intendedParentId: string | null
): Promise<{ data: ElementResponse } | { error: string }> {
	const element = await tx.assuranceElement.create({
		data: {
			caseId,
			elementType: elementType as
				| "GOAL"
				| "STRATEGY"
				| "PROPERTY_CLAIM"
				| "EVIDENCE",
			name: elementName,
			description: resolveDescription(input),
			parentId: effectiveParentId,
			...resolveUrls(input),
			assumption: input.assumption,
			justification: input.justification,
			context: input.context ?? [],
			level,
			assertionStatus: input.assertionStatus,
			// Element-level citation (ADR 0004 D5) — applicability, existence,
			// and self-citation are validated in createElementWithin before this
			// function is called.
			citedElementId: input.citedElementId,
			// Module reference (MODULE/AWAY_GOAL) — applicability, requiredness,
			// and that the editor can view the case are validated in
			// createElementWithin before this function is called.
			moduleReferenceId: input.moduleReferenceId,
			// Required for MODULE at the Prisma validation layer
			// (element-validation.ts's REQUIRED_FIELDS); harmless for every
			// other type, which doesn't declare the field applicable.
			moduleEmbedType: input.moduleEmbedType,
			// Dialogical reasoning (defeaters) — same-case existence and
			// self-reference are validated in createElementWithin before this
			// function is called.
			isDefeater: input.isDefeater ?? false,
			defeatsElementId: input.defeatsElementId,
			isPlaceholder: input.isPlaceholder ?? false,
			placeholderHint: input.placeholderHint,
			createdById: userId,
		},
		include: {
			parent: { select: { id: true, elementType: true } },
		},
	});

	// Create EvidenceLink for evidence elements with an intended parent claim
	if (intendedParentId) {
		await createEvidenceLink(tx, element.id, intendedParentId);
	}

	await touchCase(tx, caseId);

	const response = transformToResponse(element);

	// Evidence has no parentId, so transformToResponse won't set propertyClaimId.
	// Add it from the evidence link we just created.
	if (intendedParentId) {
		response.propertyClaimId = [intendedParentId];
	}

	return { data: response };
}

/**
 * Runs every create-path reference/uniqueness guard createElement needs, in
 * the exact order it previously ran them inline: parentId case-membership,
 * single-goal uniqueness, moduleReferenceId, citedElementId, then
 * defeatsElementId. Extracted (rather than left as five sequential
 * `if`-blocks in createElement) to keep createElement under the
 * cognitive-complexity budget; order is preserved byte-for-byte because nothing
 * here changes which check fires first when more than one would fail.
 *
 * A goal defeater (counter-goal) is refused without a `parentId`
 * (`GOAL_DEFEATER_NEEDS_PARENT`), and counter-goals do not count towards the
 * case's one ordinary goal (`ONE_GOAL_PER_CASE`).
 */
async function validateElementReferences(
	caseId: string,
	elementType: PrismaElementType,
	parentId: string | null | undefined,
	input: CreateElementInput,
	userId: string,
	db: TxClient
): Promise<{ error: string } | undefined> {
	if (elementType === "GOAL" && input.isDefeater && !parentId) {
		return { error: GOAL_DEFEATER_NEEDS_PARENT };
	}

	if (
		elementType === "GOAL" &&
		!input.isDefeater &&
		(await caseHasGoal(caseId, db))
	) {
		return { error: ONE_GOAL_PER_CASE };
	}

	if (parentId) {
		const parentError = await validateParentIdInCase(
			caseId,
			parentId,
			{ elementType, isDefeater: input.isDefeater },
			db
		);
		if (parentError) {
			return { error: parentError };
		}
	}

	const moduleReferenceIdError = await enforceModuleReferenceIdRules(
		elementType,
		input.moduleReferenceId,
		{ requireOnCreate: true, viewerId: userId },
		db
	);
	if (moduleReferenceIdError) {
		return { error: moduleReferenceIdError };
	}

	const citedElementIdError = await enforceCitedElementIdRules(
		elementType,
		input.citedElementId,
		input.moduleReferenceId,
		undefined,
		db
	);
	if (citedElementIdError) {
		return { error: citedElementIdError };
	}

	const defeatsElementIdError = await enforceDefeatsElementIdRules(
		caseId,
		input.defeatsElementId,
		undefined,
		db
	);
	if (defeatsElementIdError) {
		return { error: defeatsElementIdError };
	}

	return;
}

/**
 * TEA-syntax name-format guard (design note "TEA — Element Name Prefix
 * Validation"), shared by `createElement` and `updateElement` — the two
 * choke points every element mutation flows through. A no-op when `name` is
 * falsy (null/undefined/empty): names stay optional, and the rule only
 * applies when one is actually given. Resolves the acting user's enabled
 * plugin set itself so both call sites stay a single `if` check.
 *
 * `isDefeater` selects the accepted prefix form (Chris's ruling, 2026-09-15
 * — D8 of ADR 0005): defeaters are named in the GSN C-prefixed form (CP1,
 * CG1, CE1), plain elements in the ordinary form — each rejects the other.
 */
async function enforceElementNameFormat(
	elementType: string,
	name: string | null | undefined,
	userId: string,
	isDefeater = false,
	db: TxClient = prisma
): Promise<{ error: string } | undefined> {
	if (!name) {
		return;
	}
	const enabledPluginIds = await getEnabledPluginIdsForUser(userId, db);
	const nameValidation = validateElementName(
		elementType,
		name,
		enabledPluginIds,
		isDefeater
	);
	if (!nameValidation.valid) {
		return { error: nameValidation.error };
	}
	return;
}

/**
 * Everything `createElementWithin` does before it writes: the guards, the
 * property-claim level and the name, with every read going through `tx`.
 */
async function prepareElementCreate(
	tx: TxClient,
	userId: string,
	input: CreateElementInput
): Promise<
	| { error: string }
	| {
			elementType: PrismaElementType;
			elementName: string;
			intendedParentId: string | null;
			effectiveParentId: string | null | undefined;
			level: number | undefined;
	  }
> {
	const caseId = input.caseId;
	const assertionStatusError = await enforceAssertionStatusRules(
		input.assertionStatus,
		userId,
		undefined,
		tx
	);
	if (assertionStatusError) {
		return { error: assertionStatusError };
	}

	const elementType = toPrismaType(input.elementType);
	// `elementTypeSchema` (lib/schemas/element.ts) only checks `type`/
	// `elementType` is a non-empty string, and `toPrismaType` casts anything
	// it doesn't recognise straight through (upper-cased) — so an
	// unrecognised type reaches here as a value that LOOKS like a
	// PrismaElementType but isn't one the prefix registry knows. Reject it
	// now, before it reaches `generateElementName` -> `toPrefix`, which
	// throws for exactly this case (an uncaught throw here would surface as
	// an unmapped 500, not a validation error).
	if (!getCorePrefix(elementType)) {
		return { error: `Unknown element type '${input.elementType}'` };
	}
	const retiredTypeError = retiredElementTypeRefusal(elementType);
	if (retiredTypeError) {
		return { error: retiredTypeError };
	}
	const misplacedFieldError = rejectFieldsNotApplicable(elementType, input);
	if (misplacedFieldError) {
		return { error: misplacedFieldError };
	}
	const parentId = resolveParentId(input);
	const isDefeater = input.isDefeater ?? false;

	const referenceError = await validateElementReferences(
		caseId,
		elementType,
		parentId,
		input,
		userId,
		tx
	);
	if (referenceError) {
		return referenceError;
	}

	const contextError = await checkContextEntriesForElement(
		tx,
		caseId,
		undefined,
		input.context
	);
	if (contextError) {
		return { error: contextError };
	}

	const { level, parentInfo } =
		elementType === "PROPERTY_CLAIM" && parentId
			? await calculatePropertyClaimLevel(parentId, tx)
			: { level: undefined, parentInfo: null };

	const nameFormatError = await enforceElementNameFormat(
		elementType,
		input.name,
		userId,
		isDefeater,
		tx
	);
	if (nameFormatError) {
		return nameFormatError;
	}

	const elementName =
		input.name ||
		(await generateElementName(
			elementType,
			caseId,
			parentId ?? null,
			parentInfo,
			isDefeater,
			tx
		));

	// Evidence uses evidence_links instead of parentId
	const isEvidence = elementType === "EVIDENCE";
	return {
		elementType,
		elementName,
		level,
		intendedParentId: isEvidence ? (parentId ?? null) : null,
		effectiveParentId: isEvidence ? null : parentId,
	};
}

/**
 * Creates an element inside the caller's transaction: validates the input
 * (the same rules as `createElement`), names the element, writes it and its
 * evidence link, and bumps the case's `updatedAt`. Every read goes through
 * `tx`, including the count that picks the next `E<n>` name and the
 * enabled-plugin lookup behind the name check.
 *
 * Makes no permission decision: the caller must already have checked EDIT on
 * `input.caseId` for `userId`.
 */
export async function createElementWithin(
	tx: TxClient,
	userId: string,
	input: CreateElementInput
): Promise<{ data: ElementResponse } | { error: string }> {
	await lockCaseForElementWrite(tx, input.caseId);
	const prepared = await prepareElementCreate(tx, userId, input);
	if ("error" in prepared) {
		return prepared;
	}
	return await createElementInDatabase(
		tx,
		input,
		input.caseId,
		prepared.elementType,
		prepared.elementName,
		prepared.effectiveParentId,
		prepared.level,
		userId,
		prepared.intendedParentId
	);
}

/**
 * Creates a new element in a case
 */
export async function createElement(
	userId: string,
	input: CreateElementInput
): ServiceResult<ElementResponse> {
	const caseId = input.caseId;
	if (!caseId) {
		return { error: "Case ID is required" };
	}

	const hasAccess = await validateCaseAccess(userId, caseId, "EDIT");
	if (!hasAccess) {
		return { error: "Permission denied" };
	}

	try {
		return await prisma.$transaction((tx) =>
			createElementWithin(tx, userId, input)
		);
	} catch (error) {
		log.error("Failed to create element", { error });
		return { error: "Failed to create element" };
	}
}

/**
 * Gets a single element by ID
 */
export async function getElement(
	userId: string,
	elementId: string
): ServiceResult<ElementResponse> {
	try {
		const element = await prisma.assuranceElement.findFirst({
			where: { id: elementId, deletedAt: null },
			include: {
				parent: {
					select: { id: true, elementType: true },
				},
			},
		});

		if (!element) {
			return { error: "Element not found" };
		}

		// Validate user has VIEW permission on the case
		const hasAccess = await validateCaseAccess(userId, element.caseId, "VIEW");
		if (!hasAccess) {
			return { error: "Element not found" };
		}

		return { data: transformToResponse(element) };
	} catch (error) {
		log.error("Failed to get element", { error });
		return { error: "Failed to get element" };
	}
}

/**
 * Builds update data object from input, applying field mappings
 */
function buildUpdateData(input: UpdateElementInput): Record<string, unknown> {
	const updateData: Record<string, unknown> = {};

	if (input.name !== undefined) {
		updateData.name = input.name;
	}
	if (input.description !== undefined) {
		updateData.description = input.description;
	}
	if (input.shortDescription !== undefined) {
		updateData.description = input.shortDescription;
	}
	if (input.longDescription !== undefined) {
		updateData.description = input.longDescription;
	}
	applyUrlUpdates(input, updateData);
	if (input.assumption !== undefined) {
		updateData.assumption = input.assumption;
	}
	if (input.justification !== undefined) {
		updateData.justification = input.justification;
	}
	if (input.context !== undefined) {
		updateData.context = input.context;
	}
	if (input.assertionStatus !== undefined) {
		updateData.assertionStatus = input.assertionStatus;
	}
	if (input.citedElementId !== undefined) {
		updateData.citedElementId = input.citedElementId;
		// The author explicitly set (or cleared) the citation — whatever
		// dangling flag was left over from a previous deletion/detachment no
		// longer describes the current state, declared or not.
		updateData.citationDangling = false;
	}
	if (input.moduleReferenceId !== undefined) {
		updateData.moduleReferenceId = input.moduleReferenceId;
	}
	if (input.isDefeater !== undefined) {
		updateData.isDefeater = input.isDefeater;
	}
	if (input.defeatsElementId !== undefined) {
		updateData.defeatsElementId = input.defeatsElementId;
		// The author explicitly set (or cleared) the defeat target — whatever
		// dangling flag was left over from an import, a deletion or a detach no longer
		// describes the current state, declared or not (mirrors
		// citationDangling's reset above).
		updateData.defeatsDangling = false;
	}
	if (input.isPlaceholder !== undefined) {
		updateData.isPlaceholder = input.isPlaceholder;
	}
	if (input.placeholderHint !== undefined) {
		updateData.placeholderHint = input.placeholderHint;
	}

	return updateData;
}

/**
 * The pattern markers an update changes by itself, judged against the text
 * the element holds now: an explicit `isPlaceholder` in the request is left
 * to `buildUpdateData`, and a pattern's markers are never cleared.
 */
function patternMarkerChanges(
	existing: {
		assumption: string | null;
		case: { kind: CaseKind };
		context: unknown;
		description: string;
		fromPattern: boolean;
		justification: string | null;
	},
	input: UpdateElementInput
): PatternMarkerChanges {
	return patternMarkersForEdit({
		kind: existing.case.kind,
		stored: storedElementText(existing),
		edit: {
			// The aliases overwrite one another in `buildUpdateData`, longest last.
			description:
				input.longDescription ?? input.shortDescription ?? input.description,
			assumption: input.assumption,
			justification: input.justification,
			context: input.context,
		},
		placeholderSetByEdit: input.isPlaceholder !== undefined,
	});
}

/**
 * Calculates the new level for a property claim based on its new parent
 */
async function calculateNewLevel(newParentId: string): Promise<number> {
	const newParent = await prisma.assuranceElement.findFirst({
		where: { id: newParentId, deletedAt: null },
		select: { level: true, elementType: true },
	});
	if (newParent?.elementType === "PROPERTY_CLAIM") {
		return (newParent.level || 1) + 1;
	}
	return 1;
}

/**
 * Validates that setting a new parent doesn't create a circular reference.
 * Returns an error message if invalid, undefined if valid.
 */
async function validateParentChange(
	elementId: string,
	newParentId: string
): Promise<string | undefined> {
	// Cannot set parent to self
	if (elementId === newParentId) {
		return "Cannot set element as its own parent";
	}

	// Cannot set parent to a descendant (would create circular reference)
	const descendantIds = await getDescendantIds(elementId);
	if (descendantIds.includes(newParentId)) {
		return "Cannot move element to one of its descendants";
	}

	return;
}

/**
 * The refusal for any `parentId` on a piece of evidence through the general
 * edit. Starts with `parentId ` so `ERROR_MAPPINGS` answers it with a 400.
 */
export const EVIDENCE_PARENT_CHANGE_ERROR =
	"parentId cannot be set on evidence; use move or detach";

/** The refusal for clearing a `parentId` through the general edit. */
const PARENT_CLEAR_ERROR =
	"parentId cannot be cleared on the general edit; use the detach route";

/**
 * Validates and applies a parentId change to `updateData` IN PLACE, for
 * `updateElement`'s move-operation branch: existence/soft-delete/same-case
 * checks, then the circular-reference guard, then (for a property claim)
 * recalculating level. Only called when `newParentId !== undefined` —
 * `updateElement` itself still owns that "is this change present at all"
 * decision, since `undefined` (no parentId field in the input) means
 * nothing here should run at all, not even the null/detach branch.
 */
async function applyParentChangeForUpdate(
	elementId: string,
	existing: { caseId: string; elementType: PrismaElementType },
	newParentId: string | null,
	updateData: Record<string, unknown>
): Promise<{ error: string } | undefined> {
	if (newParentId === null) {
		if (existing.elementType === "EVIDENCE") {
			return { error: EVIDENCE_PARENT_CHANGE_ERROR };
		}
		// Only a goal can have no parent; anything else leaves the tree through
		// the detach route, which applies the detach rules.
		if (existing.elementType !== "GOAL") {
			return { error: PARENT_CLEAR_ERROR };
		}
		updateData.parentId = null;
		return;
	}

	// Validate new parent exists, is not deleted, and belongs to the same case
	const newParent = await prisma.assuranceElement.findUnique({
		where: { id: newParentId },
		select: { caseId: true, deletedAt: true },
	});
	if (
		!newParent ||
		newParent.deletedAt ||
		newParent.caseId !== existing.caseId
	) {
		return { error: "Element not found" };
	}

	// Evidence hangs from claims through links, never through parentId.
	if (existing.elementType === "EVIDENCE") {
		return { error: EVIDENCE_PARENT_CHANGE_ERROR };
	}

	const validationError = await validateParentChange(elementId, newParentId);
	if (validationError) {
		return { error: validationError };
	}

	updateData.parentId = newParentId;

	// Recalculate level if it's a property claim
	if (existing.elementType === "PROPERTY_CLAIM") {
		updateData.level = await calculateNewLevel(newParentId);
	}

	return;
}

/**
 * The goal rules for an update, judged on what the goal will be once the update
 * is applied: a goal defeater (counter-goal) has a parent, and a case has one
 * ordinary goal, which never takes a parent. An update that leaves `isDefeater`
 * and `parentId` alone is not
 * held to the first rule, so a counter-goal stored without a parent can still
 * be edited. A counter-goal made ordinary is the only change that can add an
 * ordinary goal, so that is the only one checked against the others.
 */
async function enforceGoalRulesOnUpdate(
	elementId: string,
	existing: {
		caseId: string;
		elementType: PrismaElementType;
		isDefeater: boolean;
		parentId: string | null;
	},
	input: UpdateElementInput,
	db: TxClient = prisma
): Promise<{ error: string } | undefined> {
	if (existing.elementType !== "GOAL") {
		return;
	}
	const isDefeater = input.isDefeater ?? existing.isDefeater;
	const newParentId = resolveParentId(input);
	const parentId = newParentId === undefined ? existing.parentId : newParentId;
	const changesPlace =
		input.isDefeater !== undefined || newParentId !== undefined;
	if (changesPlace && isDefeater && !parentId) {
		return { error: GOAL_DEFEATER_NEEDS_PARENT };
	}
	if (
		existing.isDefeater &&
		!isDefeater &&
		(await caseHasGoal(existing.caseId, db, elementId))
	) {
		return { error: ONE_GOAL_PER_CASE };
	}
	if (changesPlace && !isDefeater && parentId) {
		return { error: TOP_GOAL_NEEDS_NO_PARENT };
	}
}

/**
 * Only counter-goals hang from evidence, judged on what the element will be
 * once the update is applied: the new parent (input, else stored) and the
 * counter-goal flag (input, else stored). An update that moves nothing and
 * leaves the flag alone is not held to it, so an element already stored
 * beneath evidence can still be edited. A parent outside the case or in the
 * bin is left to the parent change, which answers "Element not found".
 */
async function enforceBeneathEvidenceOnUpdate(
	existing: {
		caseId: string;
		elementType: PrismaElementType;
		isDefeater: boolean;
		parentId: string | null;
	},
	input: UpdateElementInput
): Promise<{ error: string } | undefined> {
	const newParentId = resolveParentId(input);
	if (newParentId === undefined && input.isDefeater === undefined) {
		return;
	}
	const parentId = newParentId === undefined ? existing.parentId : newParentId;
	if (!parentId) {
		return;
	}
	const parent = await prisma.assuranceElement.findFirst({
		where: { id: parentId, caseId: existing.caseId, deletedAt: null },
		select: { elementType: true },
	});
	if (
		parent &&
		isBeneathEvidenceRefused(
			{
				elementType: existing.elementType,
				isDefeater: input.isDefeater ?? existing.isDefeater,
			},
			parent.elementType
		)
	) {
		return { error: ONLY_COUNTER_GOALS_BENEATH_EVIDENCE };
	}
}

/**
 * The rules an update must meet for the element's type: the text fields it
 * fills in belong to the type, the goal rules, and only counter-goals hang from
 * evidence. The first refusal is returned.
 */
async function enforceTypeRulesOnUpdate(
	elementId: string,
	existing: {
		caseId: string;
		elementType: PrismaElementType;
		inSandbox: boolean;
		isDefeater: boolean;
		parentId: string | null;
	},
	input: UpdateElementInput
): Promise<{ error: string } | undefined> {
	const misplacedFieldError = rejectFieldsNotApplicable(
		existing.elementType,
		input
	);
	if (misplacedFieldError) {
		return { error: misplacedFieldError };
	}
	const sideAreaError = rejectSideAreaChange(
		existing.inSandbox,
		input.inSandbox
	);
	if (sideAreaError) {
		return { error: sideAreaError };
	}
	return (
		(await enforceGoalRulesOnUpdate(elementId, existing, input)) ??
		(await enforceBeneathEvidenceOnUpdate(existing, input))
	);
}

const IN_SANDBOX_SET_ERROR =
	"inSandbox cannot be set on the general edit; use the detach route";
const IN_SANDBOX_CLEAR_ERROR =
	"inSandbox cannot be cleared on the general edit; use the attach route";

/**
 * The general edit never moves an element into or out of the side area: a
 * value equal to the stored one is accepted and ignored, any other is refused
 * and names the route that does it.
 */
function rejectSideAreaChange(
	stored: boolean,
	sent: boolean | undefined
): string | undefined {
	if (sent === undefined || sent === stored) {
		return;
	}
	return sent ? IN_SANDBOX_SET_ERROR : IN_SANDBOX_CLEAR_ERROR;
}

/**
 * Runs every field-level validation guard `updateElement` needs before it
 * touches the update itself, in the exact order it previously ran them
 * inline: assertionStatus, moduleReferenceId, citedElementId,
 * defeatsElementId, the goal rules, then name format. Extracted (mirroring
 * `validateElementReferences`'s role for `createElement`) to keep
 * `updateElement` under the cognitive-complexity budget; order is preserved
 * byte-for-byte because nothing here changes which check fires first when
 * more than one would fail.
 */
async function validateUpdateElementFields(
	elementId: string,
	existing: {
		caseId: string;
		citedElementId: string | null;
		elementType: PrismaElementType;
		inSandbox: boolean;
		isDefeater: boolean;
		moduleReferenceId: string | null;
		parentId: string | null;
	},
	input: UpdateElementInput,
	userId: string
): Promise<{ error: string } | undefined> {
	// ADR 0004 D3 write rule: assertionStatus is author-declared only —
	// see guardAssertionStatusWrite's docstring for why case-level EDIT
	// access alone isn't a sufficient gate.
	const assertionStatusError = await enforceAssertionStatusRules(
		input.assertionStatus,
		userId
	);
	if (assertionStatusError) {
		return { error: assertionStatusError };
	}

	// moduleReferenceId is MODULE/AWAY_GOAL-only, and a new or changed value
	// must name a case the editor can view. No requiredness check on update —
	// mirrors the batch update path (case-batch-update-service.ts), see
	// enforceModuleReferenceIdRules's docstring.
	const moduleReferenceIdError = await enforceModuleReferenceIdRules(
		existing.elementType,
		input.moduleReferenceId,
		{
			current: existing.moduleReferenceId,
			requireOnCreate: false,
			viewerId: userId,
		}
	);
	if (moduleReferenceIdError) {
		return { error: moduleReferenceIdError };
	}

	// ADR 0004 D5: citedElementId is AWAY_GOAL-only, must reference an
	// existing element in the case moduleReferenceId names, and cannot
	// reference the element itself. `moduleReferenceId` is the EFFECTIVE
	// value: this update's own value if it's changing moduleReferenceId too,
	// otherwise the element's existing one — citedElementId can be updated
	// on its own without moduleReferenceId appearing in the same request.
	const effectiveModuleReferenceId =
		input.moduleReferenceId !== undefined
			? input.moduleReferenceId
			: existing.moduleReferenceId;

	// Security fix (review round 2): a request that changes moduleReferenceId
	// WITHOUT also touching citedElementId would otherwise leave the
	// existing citedElementId pointing into the old case unvalidated —
	// enforceCitedElementIdRules short-circuits on citedElementId ===
	// undefined, so nothing re-checked it against the new case. Re-validate
	// the EXISTING citedElementId against the new moduleReferenceId in that
	// case, with the same rule and the same not-found-shaped error as an
	// explicit citedElementId in the request.
	let citedElementIdToValidate = input.citedElementId;
	if (citedElementIdToValidate === undefined) {
		const moduleReferenceIdChanged =
			input.moduleReferenceId !== undefined &&
			input.moduleReferenceId !== existing.moduleReferenceId;
		if (moduleReferenceIdChanged && existing.citedElementId) {
			citedElementIdToValidate = existing.citedElementId;
		}
	}

	const citedElementIdError = await enforceCitedElementIdRules(
		existing.elementType,
		citedElementIdToValidate,
		effectiveModuleReferenceId,
		elementId
	);
	if (citedElementIdError) {
		return { error: citedElementIdError };
	}

	// Last of the citation checks, so a wrong element type or a self-citation
	// keeps its own message when the stored reference is one the editor cannot
	// view.
	const citationAccessError = await enforceCitationInViewableCase(
		existing,
		input,
		userId
	);
	if (citationAccessError) {
		return { error: citationAccessError };
	}

	// Dialogical reasoning (defeaters): defeatsElementId must stay inside
	// the element's own case (existing.caseId), unlike citedElementId
	// above — see enforceDefeatsElementIdRules's docstring.
	const defeatsElementIdError = await enforceDefeatsElementIdRules(
		existing.caseId,
		input.defeatsElementId,
		elementId
	);
	if (defeatsElementIdError) {
		return { error: defeatsElementIdError };
	}

	const typeRuleError = await enforceTypeRulesOnUpdate(
		elementId,
		existing,
		input
	);
	if (typeRuleError) {
		return typeRuleError;
	}

	// Named context entries: unique names on this element, and ids unique in
	// the case. A no-op when the request leaves `context` alone.
	const contextError = await checkContextEntriesForElement(
		prisma,
		existing.caseId,
		elementId,
		input.context
	);
	if (contextError) {
		return { error: contextError };
	}

	// Name-format validation (TEA-syntax prefix). `enforceElementNameFormat`
	// is a no-op when `input.name` is `undefined` — the "not changing it"
	// case (and, per `optionalString`'s transform, also what an explicit
	// clear collapses to), so there's nothing new to validate. `isDefeater`
	// is the EFFECTIVE value (Chris's ruling, 2026-09-15 — D8 of ADR 0005):
	// this update's own value if it's changing the flag too, otherwise the
	// element's existing one — a rename without touching `isDefeater` must
	// still be checked against the element's current naming class.
	const effectiveIsDefeater =
		input.isDefeater !== undefined ? input.isDefeater : existing.isDefeater;
	return await enforceElementNameFormat(
		existing.elementType,
		input.name,
		userId,
		effectiveIsDefeater
	);
}

/**
 * Regenerates and writes the new-class name into `updateData` IN PLACE when
 * `isDefeater` is genuinely changing (differs from the existing value) and
 * the request doesn't also supply an explicit name (Chris's ruling, fix
 * round 1, 2026-09-15 — "identifiers are always set by the app"). A no-op
 * otherwise: `isDefeater` unchanged, not present in the input, or a name
 * was explicitly given (already validated against the new class by
 * `validateUpdateElementFields`, so nothing more to do here).
 */
async function applyRegeneratedNameOnDefeaterFlip(
	input: UpdateElementInput,
	existing: {
		caseId: string;
		elementType: PrismaElementType;
		isDefeater: boolean;
	},
	effectiveParentId: string | null,
	updateData: Record<string, unknown>,
	db: TxClient
): Promise<void> {
	if (
		input.isDefeater === undefined ||
		input.isDefeater === existing.isDefeater ||
		input.name !== undefined
	) {
		return;
	}
	updateData.name = await regenerateNameForIsDefeaterChange(
		existing.elementType,
		existing.caseId,
		effectiveParentId,
		input.isDefeater,
		undefined,
		db
	);
}

/**
 * Writes `data` (already validated and mapped to columns) onto an element
 * inside the caller's transaction and bumps the case's `updatedAt`. It is for
 * a caller that has already decided what to write and runs the update as one
 * step of a larger transaction of its own.
 *
 * Makes no permission decision: the caller must already have checked EDIT on
 * `caseId`.
 */
export async function updateElementWithin(
	tx: TxClient,
	elementId: string,
	caseId: string,
	data: Prisma.AssuranceElementUpdateInput
): Promise<ElementResponse> {
	const updated = await tx.assuranceElement.update({
		where: { id: elementId },
		data,
		include: {
			parent: {
				select: { id: true, elementType: true },
			},
		},
	});
	await touchCase(tx, caseId);
	return transformToResponse(updated);
}

/**
 * Writes an update under the case lock. A goal's rules are judged again on the
 * goal as it stands once the lock is held, because the checks before the
 * transaction ran while another write to the case could still be in flight.
 */
async function writeUpdateUnderCaseLock(
	tx: TxClient,
	elementId: string,
	existing: { caseId: string; elementType: PrismaElementType },
	input: UpdateElementInput,
	updateData: Prisma.AssuranceElementUpdateInput,
	flip: {
		existing: { elementType: PrismaElementType; isDefeater: boolean };
		effectiveParentId: string | null;
	}
): Promise<{ data: ElementResponse } | { error: string }> {
	await lockCaseForElementWrite(tx, existing.caseId);
	// The new name of a defeater flip is picked once the lock is held, so two
	// flips in one case see each other's names.
	await applyRegeneratedNameOnDefeaterFlip(
		input,
		{ ...existing, ...flip.existing },
		flip.effectiveParentId,
		updateData,
		tx
	);
	if (existing.elementType === "GOAL") {
		const current = await tx.assuranceElement.findUnique({
			where: { id: elementId },
			select: { isDefeater: true, parentId: true },
		});
		if (!current) {
			return { error: "Element not found" };
		}
		const goalRuleError = await enforceGoalRulesOnUpdate(
			elementId,
			{ ...existing, ...current },
			input,
			tx
		);
		if (goalRuleError) {
			return goalRuleError;
		}
	}
	return {
		data: await updateElementWithin(tx, elementId, existing.caseId, updateData),
	};
}

/**
 * Updates an existing element
 */
export async function updateElement(
	userId: string,
	elementId: string,
	input: UpdateElementInput
): ServiceResult<ElementResponse> {
	try {
		// Get existing element to check permissions (include deleted to give proper error message)
		const existing = await prisma.assuranceElement.findUnique({
			where: { id: elementId },
			select: {
				caseId: true,
				elementType: true,
				level: true,
				deletedAt: true,
				moduleReferenceId: true,
				citedElementId: true,
				isDefeater: true,
				inSandbox: true,
				parentId: true,
				// What the pattern-marker rules compare an edit with
				description: true,
				assumption: true,
				justification: true,
				context: true,
				fromPattern: true,
				case: { select: { kind: true } },
			},
		});

		if (!existing) {
			return { error: "Element not found" };
		}

		if (existing.deletedAt) {
			return { error: "Cannot update deleted element" };
		}

		// Validate user has EDIT permission
		const hasAccess = await validateCaseAccess(userId, existing.caseId, "EDIT");
		if (!hasAccess) {
			return { error: "Element not found" };
		}

		const fieldError = await validateUpdateElementFields(
			elementId,
			existing,
			input,
			userId
		);
		if (fieldError) {
			return fieldError;
		}

		// Build update data from input fields, then the markers the new text
		// changes: writing the description of a placeholder in a case takes the
		// marker off, and text changed on an element from a pattern marks it.
		const updateData = {
			...buildUpdateData(input),
			...patternMarkerChanges(existing, input),
		};

		// Handle parent change (for move operations) — `undefined` means the
		// input didn't touch parentId at all, so nothing runs.
		const newParentId = resolveParentId(input);
		if (newParentId !== undefined) {
			const parentChangeError = await applyParentChangeForUpdate(
				elementId,
				existing,
				newParentId,
				updateData
			);
			if (parentChangeError) {
				return parentChangeError;
			}
		}

		// Regenerate the name on an isDefeater flip with no explicit rename
		// (Chris's ruling, fix round 1) — uses the EFFECTIVE parent (this
		// request's own move, if any, else the element's existing parent),
		// so a simultaneous move + flip regenerates against the right class.
		const effectiveParentId =
			newParentId !== undefined ? newParentId : existing.parentId;
		return await prisma.$transaction((tx) =>
			writeUpdateUnderCaseLock(tx, elementId, existing, input, updateData, {
				existing,
				effectiveParentId,
			})
		);
	} catch (error) {
		log.error("Failed to update element", { error });
		return { error: "Failed to update element" };
	}
}

/**
 * ADR 0004 D5 integrity rule (ruled by cid + Chris, 2026-07-19): when a cited
 * element is deleted or detached from its case, citing elements are NOT left
 * pointing at a dangling id — `citedElementId` is nullified and
 * `citationDangling` is set so the citing element's own response can surface
 * a "this citation broke" indicator (consistent with the rest of the
 * codebase's soft-delete conventions: nothing is silently lost, but nothing
 * blocks the deletion/detach either). Takes the Prisma client or an open
 * transaction so callers can run it atomically with the delete/detach itself.
 */
export async function nullifyDanglingCitations(
	tx: TxClient,
	citedElementIds: string[]
): Promise<void> {
	if (citedElementIds.length === 0) {
		return;
	}
	await tx.assuranceElement.updateMany({
		where: { citedElementId: { in: citedElementIds } },
		data: { citedElementId: null, citationDangling: true },
	});
}

/**
 * When an element leaves the argument tree (deleted or detached together with
 * its descendants), a challenge elsewhere in the case that still names it is
 * left unlinked and flagged `defeatsDangling`, the same way citations are. A
 * challenge inside the removed set is left alone: it normally hangs from the
 * element it challenges and goes and comes back with it, and that holds for a
 * challenge in the bin as well. `keptIds` names further challenges to leave
 * alone: those in the bin beneath the removed element, and those the same write
 * gives a new target.
 */
export async function nullifyDanglingDefeats(
	tx: TxClient,
	caseId: string,
	removedIds: string[],
	keptIds: string[] = []
): Promise<void> {
	if (removedIds.length === 0) {
		return;
	}
	await tx.assuranceElement.updateMany({
		where: {
			caseId,
			defeatsElementId: { in: removedIds },
			id: { notIn: [...removedIds, ...keptIds] },
		},
		data: { defeatsElementId: null, defeatsDangling: true },
	});
}

/**
 * Removes the evidence link between `evidenceId` and `claimId` inside the
 * caller's transaction and bumps the case's `updatedAt`. The evidence element
 * itself is untouched.
 *
 * Makes no permission decision: the caller must already have checked EDIT on
 * `caseId`.
 */
export async function unlinkEvidenceWithin(
	tx: TxClient,
	evidenceId: string,
	claimId: string,
	caseId: string
): Promise<void> {
	await tx.evidenceLink.deleteMany({ where: { evidenceId, claimId } });
	await touchCase(tx, caseId);
}

/**
 * Soft-deletes an element and all its descendants inside the caller's
 * transaction, nullifies and flags any citations of them (ADR 0004 D5) and
 * bumps the case's `updatedAt`.
 *
 * Makes no permission decision: the caller must already have checked EDIT on
 * `caseId`.
 */
export async function deleteElementWithin(
	tx: TxClient,
	userId: string,
	elementId: string,
	caseId: string
): Promise<void> {
	const descendantIds = await getDescendantIds(elementId, tx);
	const allIds = [elementId, ...descendantIds];
	// A descendant binned on its own earlier is still part of this subtree: its
	// challenge stays with the element it challenges, for a later restore.
	const subtreeIds = await getDescendantIds(elementId, tx, {
		includeDeleted: true,
	});
	await tx.assuranceElement.updateMany({
		where: { id: { in: allIds } },
		data: { deletedAt: new Date(), deletedById: userId },
	});
	// Citations are cross-case by design (an AWAY_GOAL cites an element
	// in a DIFFERENT case), so this deliberately isn't scoped to
	// `caseId` — every deleted id (the element and its
	// descendants) may be cited from anywhere.
	await nullifyDanglingCitations(tx, allIds);
	await nullifyDanglingDefeats(tx, caseId, allIds, subtreeIds);
	await touchCase(tx, caseId);
}

/**
 * Soft-deletes an element and all its descendants
 */
export async function deleteElement(
	userId: string,
	elementId: string
): ServiceResult {
	try {
		// Get existing element to check permissions
		const existing = await prisma.assuranceElement.findUnique({
			where: { id: elementId },
			select: { caseId: true, deletedAt: true },
		});

		if (!existing) {
			return { error: "Element not found" };
		}

		if (existing.deletedAt) {
			return { error: "Element already deleted" };
		}

		// Validate user has EDIT permission
		const hasAccess = await validateCaseAccess(userId, existing.caseId, "EDIT");
		if (!hasAccess) {
			return { error: "Element not found" };
		}

		// Gather descendants, soft-delete, and nullify+flag any dangling
		// citations (ADR 0004 D5) atomically
		await prisma.$transaction(async (tx) => {
			await lockCaseForElementWrite(tx, existing.caseId);
			await deleteElementWithin(tx, userId, elementId, existing.caseId);
		});

		return { data: true };
	} catch (error) {
		log.error("Failed to delete element", { error });
		return { error: "Failed to delete element" };
	}
}

/**
 * Detaches an element (moves to sandbox)
 */
export async function detachElement(
	userId: string,
	elementId: string
): ServiceResult {
	try {
		// Get existing element to check permissions
		const existing = await prisma.assuranceElement.findUnique({
			where: { id: elementId },
			select: {
				caseId: true,
				elementType: true,
				deletedAt: true,
				isDefeater: true,
			},
		});

		if (!existing) {
			return { error: "Element not found" };
		}

		if (existing.deletedAt) {
			return { error: "Cannot detach deleted element" };
		}

		// Validate user has EDIT permission
		const hasAccess = await validateCaseAccess(userId, existing.caseId, "EDIT");
		if (!hasAccess) {
			return { error: "Element not found" };
		}

		// A counter-goal needs the parent it challenges, and the top goal is the
		// root of the case: neither leaves the argument tree.
		if (existing.elementType === "GOAL") {
			return {
				error: existing.isDefeater
					? GOAL_DEFEATER_NEEDS_PARENT
					: TOP_GOAL_CANNOT_BE_DETACHED,
			};
		}

		// Move to sandbox, clear parent, and nullify+flag any dangling
		// citations (ADR 0004 D5) atomically — a detached element is no
		// longer part of the case's argument tree, so a citation pointing at
		// it is just as broken as one pointing at a deleted element. A detach
		// moves the WHOLE subtree out of the tree (children stay parented to
		// the detached element — see attachElement's cascade below), so the
		// sweep covers descendants too, the same way deleteElement's does.
		await prisma.$transaction(async (tx) => {
			await lockCaseForElementWrite(tx, existing.caseId);
			await tx.assuranceElement.update({
				where: { id: elementId },
				data: {
					parentId: null,
					inSandbox: true,
				},
			});
			// Evidence hangs from its claims through links, so leaving the
			// tree means leaving every claim it supported.
			if (existing.elementType === "EVIDENCE") {
				await tx.evidenceLink.deleteMany({ where: { evidenceId: elementId } });
			}
			const descendantIds = await getDescendantIds(elementId, tx);
			await nullifyDanglingCitations(tx, [elementId, ...descendantIds]);
			// A descendant binned on its own is still part of the detached subtree.
			const subtreeIds = await getDescendantIds(elementId, tx, {
				includeDeleted: true,
			});
			await nullifyDanglingDefeats(
				tx,
				existing.caseId,
				[elementId, ...descendantIds],
				subtreeIds
			);
			await touchCase(tx, existing.caseId);
		});

		return { data: true };
	} catch (error) {
		log.error("Failed to detach element", { error });
		return { error: "Failed to detach element" };
	}
}

/**
 * Attaches a piece of evidence to a claim. Evidence hangs from claims through
 * links, never through `parentId`, so this adds the link and takes the
 * evidence (and anything beneath it) out of the side area.
 */
async function attachEvidence(
	evidenceId: string,
	caseId: string,
	claimId: string,
	claimType: PrismaElementType
): ServiceResult {
	if (claimType !== "PROPERTY_CLAIM") {
		return { error: "parentId must be a property claim to attach evidence" };
	}
	await prisma.$transaction(async (tx) => {
		await lockCaseForElementWrite(tx, caseId);
		await tx.evidenceLink.createMany({
			data: [{ evidenceId, claimId }],
			skipDuplicates: true,
		});
		await tx.assuranceElement.update({
			where: { id: evidenceId },
			data: { inSandbox: false },
		});
		const descendantIds = await getDescendantIds(evidenceId, tx);
		if (descendantIds.length > 0) {
			await tx.assuranceElement.updateMany({
				where: { id: { in: descendantIds } },
				data: { inSandbox: false },
			});
		}
		await touchCase(tx, caseId);
	});
	return { data: true };
}

/**
 * Attaches an element (moves from sandbox to parent)
 * Also cascades to all descendants, removing them from sandbox
 *
 * ADR 0004 D5 scope call: attaching (or restoring, in restoreElement below)
 * does NOT re-heal citations that were nullified and flagged
 * (`citationDangling`) when this element or a descendant was previously
 * detached/deleted. Re-attachment is not the same fact as "the citation is
 * valid again" — the citing AWAY_GOAL's citedElementId was already cleared,
 * and silently re-populating it here would restore a reference the author
 * never re-declared. Pinned by the "restore does not re-heal citedElementId"
 * test in element-citation-integrity.test.ts.
 */
export async function attachElement(
	userId: string,
	elementId: string,
	parentId: string
): ServiceResult {
	try {
		// Get existing element to check permissions
		const existing = await prisma.assuranceElement.findUnique({
			where: { id: elementId },
			select: {
				caseId: true,
				elementType: true,
				deletedAt: true,
				isDefeater: true,
			},
		});

		if (!existing) {
			return { error: "Element not found" };
		}

		if (existing.deletedAt) {
			return { error: "Cannot attach deleted element" };
		}

		// Validate user has EDIT permission
		const hasAccess = await validateCaseAccess(userId, existing.caseId, "EDIT");
		if (!hasAccess) {
			return { error: "Element not found" };
		}

		// Validate parent exists, is not deleted, and belongs to the same case
		const parentElement = await prisma.assuranceElement.findUnique({
			where: { id: parentId },
			select: { caseId: true, elementType: true, deletedAt: true },
		});

		if (
			!parentElement ||
			parentElement.deletedAt ||
			parentElement.caseId !== existing.caseId
		) {
			return { error: "Element not found" };
		}

		if (existing.elementType === "EVIDENCE") {
			return await attachEvidence(
				elementId,
				existing.caseId,
				parentId,
				parentElement.elementType
			);
		}

		// Validate parent change doesn't create circular reference
		const validationError = await validateParentChange(elementId, parentId);
		if (validationError) {
			return { error: validationError };
		}

		const parentRefusal = attachParentRefusal(
			existing,
			parentElement.elementType
		);
		if (parentRefusal) {
			return { error: parentRefusal };
		}

		// Calculate level, attach, and cascade sandbox removal atomically
		await prisma.$transaction(async (tx) => {
			await lockCaseForElementWrite(tx, existing.caseId);
			let level: number | undefined;
			if (existing.elementType === "PROPERTY_CLAIM") {
				const parent = await tx.assuranceElement.findFirst({
					where: { id: parentId, deletedAt: null },
					select: { level: true, elementType: true },
				});
				if (parent?.elementType === "PROPERTY_CLAIM") {
					level = (parent.level || 1) + 1;
				} else {
					level = 1;
				}
			}

			await tx.assuranceElement.update({
				where: { id: elementId },
				data: {
					parentId,
					inSandbox: false,
					...(level !== undefined ? { level } : {}),
				},
			});

			const descendantIds = await getDescendantIds(elementId, tx);
			if (descendantIds.length > 0) {
				await tx.assuranceElement.updateMany({
					where: { id: { in: descendantIds } },
					data: { inSandbox: false },
				});
			}
			await touchCase(tx, existing.caseId);
		});

		return { data: true };
	} catch (error) {
		log.error("Failed to attach element", { error });
		return { error: "Failed to attach element" };
	}
}

/**
 * Moves an element to a new parent within the same case.
 *
 * Validates:
 *  - Element exists and is not deleted
 *  - User has EDIT permission on the case
 *  - New parent exists, belongs to the same case, and is not deleted
 *  - Child/parent types are compatible (see element-compatibility)
 *  - The move does not create a circular reference
 *
 * Evidence elements use EvidenceLink rather than parentId.
 */
export async function moveElement(
	userId: string,
	elementId: string,
	newParentId: string
): ServiceResult {
	try {
		// Fetch element — validate exists and is not deleted
		const element = await prisma.assuranceElement.findUnique({
			where: { id: elementId },
			select: { caseId: true, elementType: true, deletedAt: true },
		});

		if (!element) {
			return { error: "Element not found" };
		}

		if (element.deletedAt) {
			return { error: "Element not found" };
		}

		// Validate user has EDIT permission on the case (before any type-specific checks)
		const hasAccess = await validateCaseAccess(userId, element.caseId, "EDIT");
		if (!hasAccess) {
			return { error: "Element not found" };
		}

		// Goals cannot be moved — they are the root of the hierarchy
		if (element.elementType === "GOAL") {
			return { error: "Element not found" };
		}

		// Fetch new parent — validate exists, same case, not deleted
		const newParent = await prisma.assuranceElement.findUnique({
			where: { id: newParentId },
			select: { caseId: true, elementType: true, deletedAt: true },
		});

		if (
			!newParent ||
			newParent.deletedAt ||
			newParent.caseId !== element.caseId
		) {
			return { error: "Element not found" };
		}

		// Validate the move does not create a circular reference
		const circularError = await validateParentChange(elementId, newParentId);
		if (circularError) {
			return { error: circularError };
		}

		// Check type compatibility
		const { canBeChildOf } = await import("@/lib/element-compatibility");
		const elementTypeLower = element.elementType.toLowerCase();
		const parentTypeLower = newParent.elementType.toLowerCase();

		if (!canBeChildOf(elementTypeLower, parentTypeLower)) {
			return {
				error: `${element.elementType.toLowerCase()} cannot be a child of ${newParent.elementType.toLowerCase()}`,
			};
		}

		// Perform the move atomically
		await prisma.$transaction(async (tx) => {
			await lockCaseForElementWrite(tx, element.caseId);
			if (element.elementType === "EVIDENCE") {
				// Evidence uses EvidenceLink rather than parentId
				// Remove existing evidence link(s) for this evidence element
				await tx.evidenceLink.deleteMany({
					where: { evidenceId: elementId },
				});

				// Create new evidence link to the new parent claim
				await tx.evidenceLink.create({
					data: {
						evidenceId: elementId,
						claimId: newParentId,
					},
				});
			} else {
				// Non-evidence: update parentId directly
				const updateData: Record<string, unknown> = { parentId: newParentId };

				// Recalculate level for property claims
				if (element.elementType === "PROPERTY_CLAIM") {
					const parent = await tx.assuranceElement.findFirst({
						where: { id: newParentId, deletedAt: null },
						select: { level: true, elementType: true },
					});
					updateData.level =
						parent?.elementType === "PROPERTY_CLAIM"
							? (parent.level || 1) + 1
							: 1;
				}

				await tx.assuranceElement.update({
					where: { id: elementId },
					data: updateData,
				});
			}
			await touchCase(tx, element.caseId);
		});

		return { data: true };
	} catch (error) {
		log.error("moveElement", { elementId, newParentId, userId, error });
		return { error: "Failed to move element" };
	}
}

/**
 * Gets all elements in sandbox for a case
 */
export async function getSandboxElements(
	userId: string,
	caseId: string
): ServiceResult<ElementResponse[]> {
	// Validate user has VIEW permission
	const hasAccess = await validateCaseAccess(userId, caseId, "VIEW");
	if (!hasAccess) {
		return { error: "Permission denied" };
	}

	try {
		const elements = await prisma.assuranceElement.findMany({
			where: {
				caseId,
				inSandbox: true,
				deletedAt: null,
			},
			include: {
				parent: {
					select: { id: true, elementType: true },
				},
			},
			orderBy: { createdAt: "desc" },
		});

		return { data: elements.map(transformToResponse) };
	} catch (error) {
		log.error("Failed to get sandbox elements", { error });
		return { error: "Failed to get sandbox elements" };
	}
}

/**
 * After elements are restored, renames any whose name a live element of the
 * case now also carries (a typed, imported or renumbered name taken while the
 * element was in the bin). `restoredIds` lists parents before their children.
 * A renamed element's dotted descendants follow it (P1.2.1 becomes P1.4.1);
 * any that still clash are named afresh. Names no live element shares are left
 * as they are.
 */
async function renameRestoredOnClash(
	tx: TxClient,
	caseId: string,
	restoredIds: string[]
): Promise<void> {
	const rows = await tx.assuranceElement.findMany({
		where: { id: { in: restoredIds } },
		select: {
			id: true,
			name: true,
			elementType: true,
			isDefeater: true,
			parentId: true,
		},
	});
	const byId = new Map(rows.map((row) => [row.id, row]));
	const renames: { from: string; to: string }[] = [];
	for (const id of restoredIds) {
		const row = byId.get(id);
		if (!row?.name) {
			continue;
		}
		const followed = followRenamedPrefix(row.name, renames);
		const name = (await isNameHeldByAnother(tx, caseId, id, followed))
			? await freshNameFor(tx, caseId, row)
			: followed;
		if (name !== row.name) {
			renames.push({ from: row.name, to: name });
			await tx.assuranceElement.update({ where: { id }, data: { name } });
		}
	}
}

/** A dotted name with the part a renamed ancestor gave up replaced by its new name. */
function followRenamedPrefix(
	name: string,
	renames: { from: string; to: string }[]
): string {
	let rename: { from: string; to: string } | undefined;
	for (const candidate of renames) {
		if (
			name.startsWith(`${candidate.from}.`) &&
			(!rename || candidate.from.length > rename.from.length)
		) {
			rename = candidate;
		}
	}
	return rename ? `${rename.to}${name.slice(rename.from.length)}` : name;
}

async function isNameHeldByAnother(
	tx: TxClient,
	caseId: string,
	elementId: string,
	name: string
): Promise<boolean> {
	const holder = await tx.assuranceElement.findFirst({
		where: { caseId, deletedAt: null, name, id: { not: elementId } },
		select: { id: true },
	});
	return holder !== null;
}

async function freshNameFor(
	tx: TxClient,
	caseId: string,
	row: {
		elementType: PrismaElementType;
		isDefeater: boolean;
		parentId: string | null;
	}
): Promise<string> {
	const { parentInfo } =
		row.elementType === "PROPERTY_CLAIM" && row.parentId
			? await calculatePropertyClaimLevel(row.parentId, tx)
			: { parentInfo: null };
	return await generateElementName(
		row.elementType,
		caseId,
		row.parentId,
		parentInfo,
		row.isDefeater,
		tx
	);
}

/**
 * Restores a soft-deleted element and all its descendants. Returns the name
 * the element carries once restored, which differs from the one it was
 * deleted with when another element took that name in the meantime.
 */
export async function restoreElement(
	userId: string,
	elementId: string
): ServiceResult<{ name: string | null }> {
	try {
		// Get the element (including deleted ones)
		const element = await prisma.assuranceElement.findUnique({
			where: { id: elementId },
			select: {
				parentId: true,
				caseId: true,
				deletedAt: true,
				elementType: true,
				isDefeater: true,
			},
		});

		if (!element) {
			return { error: "Element not found" };
		}

		if (!element.deletedAt) {
			return { error: "Element is not deleted" };
		}

		// Validate user has EDIT permission
		const hasAccess = await validateCaseAccess(userId, element.caseId, "EDIT");
		if (!hasAccess) {
			return { error: "Element not found" };
		}

		// Verify parent is not deleted (if exists)
		if (element.parentId) {
			const parent = await prisma.assuranceElement.findUnique({
				where: { id: element.parentId },
				select: { deletedAt: true },
			});
			if (parent?.deletedAt) {
				return { error: "Cannot restore: parent element is deleted" };
			}
		}

		// Gather deleted descendants and restore atomically
		// A deleted top goal comes back only while the case has no other one,
		// judged under the case lock so a goal made in the meantime counts.
		return await prisma.$transaction(
			async (
				tx
			): ServiceResult<{
				name: string | null;
			}> => {
				await lockCaseForElementWrite(tx, element.caseId);
				if (
					element.elementType === "GOAL" &&
					!element.isDefeater &&
					(await caseHasGoal(element.caseId, tx, elementId))
				) {
					return { error: ONE_GOAL_PER_CASE };
				}
				const descendantIds = await getDeletedDescendantIds(elementId, tx);
				const allIds = [elementId, ...descendantIds];
				await tx.assuranceElement.updateMany({
					where: { id: { in: allIds } },
					data: { deletedAt: null, deletedById: null },
				});
				await renameRestoredOnClash(tx, element.caseId, allIds);
				await touchCase(tx, element.caseId);
				const restored = await tx.assuranceElement.findUnique({
					where: { id: elementId },
					select: { name: true },
				});
				return { data: { name: restored?.name ?? null } };
			}
		);
	} catch (error) {
		log.error("Failed to restore element", { error });
		return { error: "Failed to restore element" };
	}
}
