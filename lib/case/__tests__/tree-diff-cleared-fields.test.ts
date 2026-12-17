import { describe, expect, it } from "vitest";
import type { CaseExportNested, TreeNode } from "@/lib/schemas/case-export";
import { computeTreeDiff } from "../tree-diff";

const GOAL_ID = "00000000-0000-4000-8000-000000000001";
const CLAIM_ID = "00000000-0000-4000-8000-000000000002";
const OTHER_ID = "00000000-0000-4000-8000-000000000003";
const MODULE_ID = "00000000-0000-4000-8000-000000000004";

function documentWith(children: TreeNode[]): CaseExportNested {
	return {
		version: "1.1",
		exportedAt: "2026-10-19T00:00:00.000Z",
		case: { name: "Case", description: "" },
		tree: {
			id: GOAL_ID,
			type: "GOAL",
			name: "G1",
			description: "Goal",
			inSandbox: false,
			children,
		},
	};
}

function claim(fields: Partial<TreeNode> = {}): TreeNode {
	return {
		id: CLAIM_ID,
		type: "PROPERTY_CLAIM",
		name: "P1",
		description: "Claim",
		inSandbox: false,
		children: [],
		...fields,
	};
}

/** The changes for a claim holding `held` once the lines named in `removed` are gone. */
function removing(held: Partial<TreeNode>, removed: string[]) {
	const edited: Record<string, unknown> = { ...claim(held) };
	for (const field of removed) {
		delete edited[field];
	}
	return computeTreeDiff(
		documentWith([claim(held)]),
		documentWith([edited as unknown as TreeNode])
	);
}

describe("a line removed from the document", () => {
	it.each([
		["assumption", { assumption: "An assumption" }],
		["justification", { justification: "A reason" }],
		["role", { role: "SUPPORTING" as const }],
		["url", { url: "https://example.org" }],
		["modulePublicSummary", { modulePublicSummary: "A summary" }],
		["assertionStatus", { assertionStatus: "ASSUMED" as const }],
		["placeholderHint", { isPlaceholder: true, placeholderHint: "A hint" }],
	])("clears %s with null", (field, held) => {
		const { changes, summary } = removing(held, [field]);

		expect(changes).toEqual([
			{
				type: "update",
				elementId: CLAIM_ID,
				data: { [field]: null },
			},
		]);
		expect(summary.updated).toBe(1);
	});

	it("clears the context with an empty list", () => {
		const { changes } = removing({ context: ["A note"] }, ["context"]);

		expect(changes).toEqual([
			{ type: "update", elementId: CLAIM_ID, data: { context: [] } },
		]);
	});

	it("turns the counter-goal flag off with false", () => {
		const held = {
			id: OTHER_ID,
			type: "GOAL" as const,
			name: "CG1",
			description: "Counter",
			inSandbox: false,
			isDefeater: true,
			children: [],
		};
		const { isDefeater: _removed, ...without } = held;

		const { changes } = computeTreeDiff(
			documentWith([claim({ children: [held] })]),
			documentWith([claim({ children: [without] })])
		);

		expect(changes).toEqual([
			{ type: "update", elementId: OTHER_ID, data: { isDefeater: false } },
		]);
	});

	it("clears the target a challenge names with null", () => {
		const { changes } = removing({ defeatsElementId: GOAL_ID }, [
			"defeatsElementId",
		]);

		expect(changes).toEqual([
			{
				type: "update",
				elementId: CLAIM_ID,
				data: { defeatsElementId: null },
			},
		]);
	});

	it("leaves the level to the server", () => {
		expect(removing({ level: 2 }, ["level"]).changes).toEqual([]);
	});

	it("sends and counts nothing for a module's referenced case or embed type", () => {
		const module = {
			id: MODULE_ID,
			type: "MODULE" as const,
			name: "M1",
			description: "A module",
			inSandbox: false,
			moduleReferenceId: CLAIM_ID,
			moduleEmbedType: "REFERENCE" as const,
			children: [],
		};
		const {
			moduleReferenceId: _case,
			moduleEmbedType: _embed,
			...without
		} = module;

		const { changes, summary } = computeTreeDiff(
			documentWith([module]),
			documentWith([without])
		);

		expect(changes).toEqual([]);
		expect(summary).toEqual({ created: 0, updated: 0, deleted: 0, moved: 0 });
	});

	it("sends nothing for a field that was empty and is still left out", () => {
		expect(
			removing({}, ["assumption", "context", "isDefeater"]).changes
		).toEqual([]);
	});
});
