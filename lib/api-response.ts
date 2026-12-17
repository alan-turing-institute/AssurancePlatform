import { NextResponse } from "next/server";
import {
	type ValidatedSession,
	validateSession,
} from "./auth/validate-session";
import {
	AppError,
	type ErrorCode,
	forbidden,
	handleError,
	notFound,
	payloadTooLarge,
	unauthorised,
	unprocessable,
	validationError,
} from "./errors";

// ---------------------------------------------------------------------------
// Response helpers
// ---------------------------------------------------------------------------

interface ApiErrorBody {
	code: ErrorCode;
	error: string;
	fieldErrors?: Record<string, string>;
}

/** Create a JSON error response from an `AppError`. */
export function apiError(error: AppError): NextResponse<ApiErrorBody> {
	return NextResponse.json(
		{
			error: error.message,
			code: error.code,
			...(error.fieldErrors && { fieldErrors: error.fieldErrors }),
		},
		{ status: error.statusCode }
	);
}

/** Create a JSON error response from an unknown caught value. */
export function apiErrorFromUnknown(
	error: unknown
): NextResponse<ApiErrorBody> {
	return apiError(handleError(error));
}

/** Create a JSON success response. */
export function apiSuccess<T>(data: T, status = 200): NextResponse<T> {
	return NextResponse.json(data, { status });
}

/**
 * The 400 answer for an import file that failed validation. The "path:
 * message" strings reach the client as their own top-level array, because the
 * import dialog reads `validationErrors` specifically; the shared envelope
 * carries only `fieldErrors`, a record of strings, which cannot hold a list.
 */
export function apiImportValidationError(
	error: string,
	validationErrors: string[]
): NextResponse {
	return NextResponse.json(
		{ error, code: "VALIDATION", validationErrors },
		{ status: 400 }
	);
}

/**
 * Create a 429 Too Many Requests response.
 * Optionally sets the `Retry-After` header in seconds.
 */
export function apiRateLimited(
	reason: string,
	retryAfterMs?: number
): NextResponse<ApiErrorBody> {
	const response = apiError(
		new AppError({ code: "RATE_LIMITED", message: reason })
	);
	if (retryAfterMs) {
		response.headers.set("Retry-After", String(Math.ceil(retryAfterMs / 1000)));
	}
	return response;
}

// ---------------------------------------------------------------------------
// Auth helpers
// ---------------------------------------------------------------------------

/**
 * Validates the session and returns the user ID.
 * Throws `unauthorised()` if no valid session exists.
 */
export async function requireAuth(): Promise<string> {
	const session = await requireAuthSession();
	return session.userId;
}

/**
 * Validates the session and returns the full session object.
 * Throws `unauthorised()` if no valid session exists.
 * Use this when you need username/email (e.g. for SSE event payloads).
 */
export async function requireAuthSession(): Promise<ValidatedSession> {
	const session = await validateSession();
	if (!session) {
		throw unauthorised();
	}
	return session;
}

// ---------------------------------------------------------------------------
// Service error mapping
// ---------------------------------------------------------------------------

/** A pattern is either a case-insensitive substring, or a `RegExp` for shapes a bare substring would over-match. */
type ErrorPattern = string | RegExp;

function matchesPattern(error: string, pattern: ErrorPattern): boolean {
	if (typeof pattern === "string") {
		return error.toLowerCase().includes(pattern.toLowerCase());
	}
	return pattern.test(error);
}

/** Shared factory for every "the resource exists but is in the wrong state for this action" error below. */
const conflict = () => new AppError({ code: "CONFLICT", message: "" });

const ERROR_MAPPINGS: Array<{
	pattern: ErrorPattern;
	factory: () => AppError;
}> = [
	// `health-evidence-service.ts`'s bound-check refusal: the request is
	// well-formed but names a check other than the one the claim is bound to
	// (422). Anchored and listed first because the message embeds a
	// producer-supplied check name, which must not be able to trigger any of
	// the substring patterns below.
	{
		pattern: /^This claim is bound to check /,
		factory: () => unprocessable(""),
	},
	// `context-entry-rules.ts` and `lib/schemas/context-entry.ts`: a named
	// context entry that breaks a rule (a repeated name or id) is a validation
	// failure (400). Anchored and listed before the substring patterns below
	// because the message embeds an author-chosen name.
	{ pattern: /^Context entry /, factory: () => validationError("") },
	{ pattern: "Permission denied", factory: () => forbidden() },
	{ pattern: "unauthorised", factory: () => unauthorised() },
	{ pattern: "not found", factory: () => notFound() },
	{ pattern: "already", factory: conflict },
	// `health-evidence-service.ts`'s `reinstateHealthEvidence`: reinstating a
	// record that has no open revocation is a state conflict, like revoking
	// one twice ("already revoked" above).
	{ pattern: /^This record is not revoked$/, factory: conflict },
	// `health-evidence-service.ts`'s `changeBoundCheck`: while a claim has
	// accepted evidence settings, its check is set there, so changing the
	// binding by hand is a state conflict (409).
	{
		pattern: /^This claim's check is set in its evidence settings$/,
		factory: conflict,
	},
	// `health-criteria-service.ts`: saving accepted settings as a suggestion,
	// and stopping the use of settings that are already inactive, are state
	// conflicts (409).
	{
		pattern: /^Accepted settings cannot be saved as a suggestion$/,
		factory: conflict,
	},
	{ pattern: /^These settings are already inactive$/, factory: conflict },
	// `health-criteria-service.ts`'s `saveCriteria`: a save made from settings
	// that were replaced since the form read them is a state conflict (409).
	{
		pattern: /^These settings were changed by someone else$/,
		factory: conflict,
	},
	// `health-criteria-service.ts`: adding an evidence node to settings that are
	// not accepted, or to a claim that already has a live node, is a state
	// conflict (409). So is any failure that means another change to the case
	// got in first (a deadlock or write conflict, or a record that went missing
	// before it could be locked): the person is told to try again.
	{ pattern: /^These settings are not accepted$/, factory: conflict },
	{
		pattern: /^This claim already has a live evidence node$/,
		factory: conflict,
	},
	{
		pattern: /^The case changed while you were saving\. Try again\.$/,
		factory: conflict,
	},
	// `publish-service.ts`'s `publishAssuranceCase` and `updatePublishedCase`:
	// a conversion between a case and a pattern committed while a publish or
	// republish was being written, or (for a republish) the case was
	// unpublished in that window, so nothing was written (409).
	{
		pattern: /^The case changed while it was being published\. Try again\.$/,
		factory: conflict,
	},
	// `file-storage-service.ts`'s `validateFile` — a declared MIME type
	// outside the allowed set, or one whose content signature doesn't match
	// what was declared (AP-QA-007), is a validation failure (400), not the
	// unmapped 500 this fell through to before: no earlier entry in this
	// table matched "Invalid file type", so `saveFile`'s rejection reached
	// production users as an internal error rather than a 400.
	{ pattern: "Invalid file type", factory: () => validationError("") },
	// `file-storage-service.ts`'s `validateFile` post-parse size check
	// ("File size exceeds maximum of…", AP-QA-007 §2's fix-up) — the
	// multipart cap (`MAX_FILE_SIZE + 16 KiB`) admits a file whose own bytes
	// still exceed `MAX_FILE_SIZE`, so this is the same 413 the streaming cap
	// gives for an oversized body, not an unmapped 500.
	{ pattern: "exceeds maximum", factory: () => payloadTooLarge() },
	// `assertPluginEnabledForUser` ("Plugin '<id>' is not enabled",
	// `plugin-enablement-service.ts`'s `assertPluginEnabledForUser`) — a
	// plugin switched off (deployment, or user-level) is a clean, expected
	// refusal for any plugin's machine/human routes, not a 500. Matched here
	// rather than in each plugin route so every current and future plugin
	// gets it for free. Anchored to the producing service's exact message
	// shape (not a bare "not enabled" substring) so an unrelated service
	// error that happens to contain that phrase for a different reason isn't
	// misclassified as a plugin-disabled 403.
	{ pattern: /^Plugin '.+' is not enabled$/, factory: () => forbidden() },
	// `assertModelPluginEnabled` (`plugin-enablement-service.ts`): none of the
	// plugins that use models is on for the user — the same refusal (403).
	{
		pattern: /^No plugin that uses models is enabled$/,
		factory: () => forbidden(),
	},
	// `integration-registry-service.ts` / `lib/schemas/integration.ts`
	// (integration management API, work item 7): an unknown scope is a
	// validation failure (400), not an unmapped 500.
	{ pattern: /^Unknown scope/, factory: () => validationError("") },
	// `element-service.ts`'s `createElement`: an unrecognised `type`/
	// `elementType` (schema-level, `lib/schemas/element.ts`'s
	// `elementTypeSchema`, only checks it's a non-empty string — a bad value
	// reaches the service) is a validation failure (400), not a 500. Without
	// this guard the bad type used to reach `generateElementName` -> `toPrefix`,
	// which throws for anything the prefix registry doesn't know.
	{ pattern: /^Unknown element type/, factory: () => validationError("") },
	// `element-service.ts`'s `rejectDeclaredAsCited` (ADR 0004 D3): AS_CITED
	// is machine-derived from the cited element's own status, never author-
	// declared — a rejected write is a validation failure (400), not a 500.
	{
		pattern: /^assertionStatus cannot be set to AS_CITED/,
		factory: () => validationError(""),
	},
	// `element-service.ts`'s `rejectCitedElementIdIfNotApplicable` /
	// `validateCitedElementId` (ADR 0004 D5): a bad `citedElementId` (wrong
	// element type, nonexistent target, self-citation) is a validation
	// failure (400), not a 500.
	{ pattern: /^citedElementId /, factory: () => validationError("") },
	// `element-service.ts`'s `rejectModuleReferenceIdIfNotApplicable` /
	// `rejectMissingModuleReferenceId` / `validateModuleReferenceId`: a bad
	// `moduleReferenceId` (wrong element type, missing on a required type,
	// target case that is missing, in the bin or not viewable by the editor)
	// is a validation failure (400), not a 500.
	{ pattern: /^moduleReferenceId /, factory: () => validationError("") },
	// `element-service.ts`'s `validateDefeatsElementId`: a bad
	// `defeatsElementId` (cross-case, nonexistent, soft-deleted, or
	// self-reference target) is a validation failure (400), not a 500 —
	// same shape as citedElementId/moduleReferenceId above.
	{ pattern: /^defeatsElementId /, factory: () => validationError("") },
	// `element-service.ts`'s goal rules, on create, update and the batch editor:
	// a goal defeater without a `parentId` would be a second root goal — a
	// validation failure (400), not a 500. The same pattern answers a parentId
	// on evidence through the general edit, and attaching evidence to anything
	// other than a property claim, and putting anything but a counter-goal
	// beneath a piece of evidence.
	{ pattern: /^parentId /, factory: () => validationError("") },
	// The general edit and the batch never move an element into or out of the
	// side area; detach and attach do. A validation failure (400).
	{
		pattern: /^inSandbox cannot be (set|cleared|changed) /,
		factory: () => validationError(""),
	},
	// `element-service.ts`'s `rejectFieldsNotApplicable`: a text field filled in
	// on an element type that does not hold it (an assumption on evidence) is a
	// validation failure (400), not a silent drop.
	{
		pattern:
			/^(assumption|justification|context|url|URL|urls) is not applicable to /,
		factory: () => validationError(""),
	},
	// Detaching the top goal would leave the case without a root: a validation
	// failure (400), as for a counter-goal detached from its parent.
	{
		pattern: /^The top goal cannot be detached$/,
		factory: () => validationError(""),
	},
	// A second ordinary goal in a case is a rule refusal (422), not a 500. It is
	// not a 409: that code on the batch endpoint means another person changed
	// the case, and the JSON editor reads it that way.
	{
		pattern: /^A case can only have one goal claim$/,
		factory: () => unprocessable(""),
	},
	// `case-batch-update-service.ts`: a batch that updates an element twice, or
	// updates and deletes it, is a validation failure (400), not a 500.
	{
		pattern: /^A batch can change an element only once/,
		factory: () => validationError(""),
	},
	// A create in a batch that would bring an element back as another type
	// than the one it has: a validation failure (400).
	{
		pattern: /^Element .* cannot be brought back as a different type: /,
		factory: () => validationError(""),
	},
	// A move that would put an element beneath itself, directly or through
	// other moves: the batch's "Circular reference detected" refusal, and the
	// single-element edit, move and attach refusals. A validation failure
	// (400), not a 500.
	{
		pattern: /^Circular reference detected when moving element /,
		factory: () => validationError(""),
	},
	{
		pattern:
			/^Cannot (set element as its own parent|move element to one of its descendants)$/,
		factory: () => validationError(""),
	},
	// `lib/schemas/element-validation.ts`'s `validateElementName` (TEA-syntax
	// element-name prefix validation): a name that doesn't match its type's
	// registered prefix format is a validation failure (400), not a 500.
	// `describeExpectedFormat` (prefix-registry.ts) produces one of two exact
	// shapes depending on whether the type is one of the ten known core
	// types — "<Type> names must look like ..." normally, or the generic
	// "Names must follow this element type's registered format" fallback for
	// a type it doesn't recognise — both matched here rather than a single
	// pattern, so an unrecognised element type's name error doesn't fall
	// through to an unmapped 500 the way the type itself once did. Neither
	// alternative is a generic word, so an unrelated service error
	// mentioning "names" for a different reason isn't misclassified.
	{
		pattern: / names must look like | element type's registered format/,
		factory: () => validationError(""),
	},
	// Lifecycle/state-guard errors from the integration registry service —
	// the integration or token exists and is owned by the caller, but its
	// current status makes the requested action a no-op or a terminal-state
	// violation (e.g. reactivating a REVOKED integration, or issuing/
	// rotating a token against one that isn't ACTIVE, or granting case access
	// through one that isn't ACTIVE). None of these contain "already" or
	// "not found", so without this entry they'd fall through to INTERNAL
	// (500) the first time an HTTP route ever surfaced them.
	//
	// `grantIntegrationCaseAccess` reports its non-ACTIVE guard as two
	// DISTINCT status-specific messages ("...for a suspended integration" /
	// "...for a revoked integration"), not one uniform "non-active" string
	// (QA, 2026-07-14 — a client that keys its own copy off a held prop can
	// go stale cross-tab; the uniform message gave it nothing to recover
	// with). The service's own gate still fails closed on `!== "ACTIVE"`
	// rather than allowlisting just these two statuses, so the original
	// uniform "...for a non-active integration" string remains a live
	// (if unreachable while `IntegrationStatus` stays a 3-value enum)
	// fallback — kept here too, or that fallback would 500 as INTERNAL
	// instead of 409. All three collapse to the same 409 CONFLICT here.
	{
		pattern:
			/^Cannot (suspend|reactivate) a revoked integration$|^Cannot (issue|rotate) a token for a non-active integration$|^Cannot grant case access for a (suspended|revoked|non-active) integration$|^Cannot rotate a revoked token$|^Cannot rotate an expired token$/,
		factory: conflict,
	},
	// `user-management-service.ts`'s `deleteAccount` — owned integrations
	// (ON DELETE RESTRICT) block account deletion until removed (no
	// reassignment path in 1.0). Anchored `^...$` like its two siblings
	// above, not a bare substring (vincent minor, review round 2 — this
	// used to be unanchored, the odd one out of the three lifecycle
	// patterns in this array).
	{
		pattern: /^Remove your \d+ integrations? before deleting your account$/,
		factory: conflict,
	},
	// `case-information-service.ts`'s `upsertCaseInformation`: a
	// `featureImageUrl` that is neither empty, this case's own feature-image
	// route address, nor a genuine external `https://` address (a bare
	// storage key, another case's route address, a legacy
	// `/uploads/...`/blob address, or an `http://` address) is a validation
	// failure (400), not a 500.
	{ pattern: /^featureImageUrl must be/, factory: () => validationError("") },
	// `publish-service.ts`'s `publishAssuranceCase` and `updatePublishedCase`:
	// a case with placeholders left in its argument, or variables with no
	// value mentioned in it, is refused with the numbers still to fill in — a
	// validation failure (400), as for incomplete case information, not a 500.
	// The message is either count or both, "2 elements still to fill in; 1
	// variable with no value".
	{
		pattern:
			/^\d+ elements? still to fill in(; \d+ variables? with no value)?$|^\d+ variables? with no value$/,
		factory: () => validationError(""),
	},
	// `password-reset-service.ts`'s `resetPassword` and `validateResetToken`: a
	// reset link that is used, expired or unknown gets this one message, so
	// nobody can tell which links exist — a validation failure (400), not a 500.
	{
		pattern: /^Invalid or expired reset token$/,
		factory: () => validationError(""),
	},
	// `case-invite-service.ts`'s `acceptInvite`: a code that matches no invite
	// or an invite past its end date is a validation failure (400); an invite
	// sent to another address is a permission refusal (403). Anchored so a
	// message that merely mentions these words is not caught.
	{ pattern: /^Invalid invite$/, factory: () => validationError("") },
	{ pattern: /^Invite has expired$/, factory: () => validationError("") },
	{
		pattern: /^Invite was sent to a different email address$/,
		factory: () => forbidden(),
	},
	// `validatePassword` (`lib/validation/validators.ts`) returns the first
	// failing message of `passwordSchema` (`lib/schemas/user.ts`); reset,
	// change-password and registration pass it on, so a weak password is a
	// validation failure (400), not a 500.
	{
		pattern:
			/^Password must (be at least 8 characters|contain at least one (uppercase letter|number|special character))$/,
		factory: () => validationError(""),
	},
	// `user-management-service.ts`'s `changePassword`: a wrong current password
	// is a validation failure (400); an account with no local password to
	// change (a sign-in provider account, or one with no password set) is
	// refused outright (403).
	{
		pattern: /^Current password is incorrect$/,
		factory: () => validationError(""),
	},
	{
		pattern:
			/^Password change is not available for OAuth accounts$|^No password set for this account$/,
		factory: () => forbidden(),
	},
	// `publish-service.ts`'s `unpublishAssuranceCase` and `updatePublishedCase`:
	// the case is a draft, so there is nothing to unpublish or update — a state
	// conflict (409), not a 500.
	{ pattern: /^Case is not published$/, factory: conflict },
	// `publish-service.ts`'s `updatePublishedCase`: the case is marked published
	// but has no current published row — a state conflict (409).
	{ pattern: /^No published version found$/, factory: conflict },
	// `publish-service.ts`'s `executeStatusTransition`: a status change the case
	// cannot make from where it is, such as DRAFT to DRAFT — a state conflict
	// (409).
	{ pattern: /^Invalid status transition: /, factory: conflict },
	// `case-information-service.ts`'s `CASE_INFORMATION_INCOMPLETE`, raised by
	// `publishSnapshot` when the composed snapshot lacks a required field — a
	// validation failure (400), as at the route's own gate.
	{
		pattern:
			/^Case information is incomplete — add the missing fields before publishing$/,
		factory: () => validationError(""),
	},
];

/**
 * Converts a service-layer error string into an `AppError`.
 * Matches known patterns (case-insensitive for strings) and falls back to INTERNAL.
 */
export function serviceErrorToAppError(error: string): AppError {
	for (const { pattern, factory } of ERROR_MAPPINGS) {
		if (matchesPattern(error, pattern)) {
			// Preserve the original message from the service
			const appError = factory();
			return new AppError({
				code: appError.code,
				message: error,
			});
		}
	}

	return new AppError({ code: "INTERNAL", message: error });
}

/**
 * The answer for a case import that failed. A file that failed validation gets
 * the list of validation messages (`apiImportValidationError`); any other
 * failure is mapped from its service error message.
 */
export function apiImportFailure(failure: {
	error: string;
	validationErrors?: string[];
}): NextResponse {
	if (failure.validationErrors?.length) {
		return apiImportValidationError(failure.error, failure.validationErrors);
	}
	return apiError(serviceErrorToAppError(failure.error));
}
