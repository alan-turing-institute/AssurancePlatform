import { z } from "zod";
import { nullableUrlSchema, placeholderHintInputSchema } from "./base";
import { AssertionStatusSchema } from "./case-export";
import { ContextEntrySchema } from "./context-entry";

/**
 * Per-assertion status on a batch create/update payload (ADR 0004 D3).
 * Shape only — the D3 write rule (author-declared, never machine-
 * overwritten; AS_CITED is derived-only) is enforced in
 * case-batch-update-service.ts via element-service.ts's shared guard, not
 * here — mirrors lib/schemas/element.ts's assertionStatusInputSchema.
 */
const assertionStatusInputSchema = AssertionStatusSchema.nullable().optional();

/**
 * `fromPattern` and `modifiedFromPattern` on a change. Only the server sets
 * them (when a case is started from a pattern and when text is edited), but a
 * document saved from an earlier export still carries them, so a change that
 * has them is accepted and they are dropped.
 */
const ignoredPatternMarkers = {
	fromPattern: z
		.boolean()
		.optional()
		.transform(() => undefined),
	modifiedFromPattern: z
		.boolean()
		.optional()
		.transform(() => undefined),
};

/**
 * Schema for batch update request body.
 * Extracted from cases/[id]/batch/route.ts for reuse.
 */
export const batchUpdateRequestSchema = z.strictObject({
	changes: z
		.array(
			z.discriminatedUnion("type", [
				z.strictObject({
					type: z.literal("create"),
					elementId: z.string().uuid(),
					parentId: z.string().uuid().nullable(),
					data: z.strictObject({
						id: z.string().uuid(),
						type: z.string(),
						name: z.string().nullable(),
						description: z.string(),
						inSandbox: z.boolean(),
						role: z.string().nullable().optional(),
						assertionStatus: assertionStatusInputSchema,
						assumption: z.string().nullable().optional(),
						justification: z.string().nullable().optional(),
						context: z.array(ContextEntrySchema).optional(),
						url: nullableUrlSchema,
						level: z.number().nullable().optional(),
						moduleReferenceId: z.string().optional(),
						moduleEmbedType: z.string().optional(),
						modulePublicSummary: z.string().nullable().optional(),
						isDefeater: z.boolean().optional(),
						defeatsElementId: z.string().optional(),
						isPlaceholder: z.boolean().optional(),
						placeholderHint: placeholderHintInputSchema,
						...ignoredPatternMarkers,
					}),
				}),
				z.strictObject({
					type: z.literal("update"),
					elementId: z.string().uuid(),
					data: z.strictObject({
						name: z.string().nullable().optional(),
						description: z.string().optional(),
						inSandbox: z.boolean().optional(),
						parentId: z.string().uuid().nullable().optional(),
						role: z.string().nullable().optional(),
						assertionStatus: assertionStatusInputSchema,
						assumption: z.string().nullable().optional(),
						justification: z.string().nullable().optional(),
						context: z.array(ContextEntrySchema).optional(),
						url: nullableUrlSchema,
						level: z.number().nullable().optional(),
						moduleReferenceId: z.string().optional(),
						moduleEmbedType: z.string().optional(),
						modulePublicSummary: z.string().nullable().optional(),
						isDefeater: z.boolean().optional(),
						defeatsElementId: z.string().nullable().optional(),
						isPlaceholder: z.boolean().optional(),
						placeholderHint: placeholderHintInputSchema,
						...ignoredPatternMarkers,
					}),
				}),
				z.strictObject({
					type: z.literal("delete"),
					elementId: z.string().uuid(),
				}),
				z.strictObject({
					type: z.literal("link_evidence"),
					evidenceId: z.string().uuid(),
					claimId: z.string().uuid(),
				}),
				z.strictObject({
					type: z.literal("unlink_evidence"),
					evidenceId: z.string().uuid(),
					claimId: z.string().uuid(),
				}),
			])
		)
		.max(
			1000,
			"Batch is too large - split into batches of 1000 changes or fewer."
		),
	expectedVersion: z.string().datetime().optional(),
});

export type BatchUpdateRequestSchemaInput = z.input<
	typeof batchUpdateRequestSchema
>;
export type BatchUpdateRequestSchemaOutput = z.output<
	typeof batchUpdateRequestSchema
>;
