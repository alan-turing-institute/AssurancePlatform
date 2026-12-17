import { describe, expect, it } from "vitest";
import type { CaseExportNested, TreeNode } from "@/lib/schemas/case-export";
import { buildJsonEditHistory } from "../json-edit-history";
import { computeTreeDiff, type ElementChange } from "../tree-diff";

const GOAL = "00000000-0000-4000-8000-000000000001";
const FIRST = "00000000-0000-4000-8000-000000000002";
const SECOND = "00000000-0000-4000-8000-000000000003";
const SUB = "00000000-0000-4000-8000-000000000004";
const EVIDENCE = "00000000-0000-4000-8000-000000000005";
const COUNTER = "00000000-0000-4000-8000-000000000006";
const CASE_ID = "case-1";

function node(
	id: string,
	type: TreeNode["type"],
	name: string,
	fields: Partial<TreeNode> = {},
	children: TreeNode[] = []
): TreeNode {
	return {
		id,
		type,
		name,
		description: `${name} text`,
		inSandbox: false,
		assertionStatus: "ASSERTED",
		...fields,
		children,
	};
}

function documentOf(children: TreeNode[]): CaseExportNested {
	return {
		version: "1.1",
		exportedAt: "2026-10-19T00:00:00.000Z",
		case: { name: "Case", description: "" },
		tree: node(GOAL, "GOAL", "G1", { role: "TOP_LEVEL" }, children),
	};
}

/** The case as it starts: two claims, a sub-claim under the first, and evidence under both claims. */
function start(): CaseExportNested {
	const evidence = () => node(EVIDENCE, "EVIDENCE", "E1");
	return documentOf([
		node(FIRST, "PROPERTY_CLAIM", "P1", {}, [
			node(SUB, "PROPERTY_CLAIM", "P3", {}, []),
			evidence(),
		]),
		node(SECOND, "PROPERTY_CLAIM", "P2", {}, [evidence()]),
	]);
}

/** The history of an edit; `readBack` is the document the server returns, the edited one when not given. */
function historyOf(
	before: CaseExportNested,
	edited: CaseExportNested,
	readBack: CaseExportNested = edited
) {
	const applied = computeTreeDiff(before, edited).changes;
	const entry = buildJsonEditHistory({
		applied,
		before,
		after: readBack,
		caseId: CASE_ID,
		description: "JSON editor",
	});
	const batch = entry?.commands[0]?.batch;
	if (!batch) {
		throw new Error("The edit recorded no batch command");
	}
	return { applied, batch, entry };
}

function typesOf(changes: ElementChange[]): string[] {
	return changes.map((change) =>
		"elementId" in change
			? `${change.type}:${change.elementId}`
			: `${change.type}:${change.evidenceId}:${change.claimId}`
	);
}

describe("the history of a JSON editor edit", () => {
	it("is one batch command holding the case id and both lists", () => {
		const edited = documentOf([node(SECOND, "PROPERTY_CLAIM", "P2", {}, [])]);

		const { entry, batch } = historyOf(start(), edited);

		expect(entry?.commands).toHaveLength(1);
		expect(entry?.commands[0]).toMatchObject({ type: "batch" });
		expect(batch.caseId).toBe(CASE_ID);
	});

	it("undoes a deletion by creating the element and its sub-claim and linking its evidence again", () => {
		const before = start();
		const edited = structuredClone(before);
		edited.tree.children = edited.tree.children.filter(
			(child) => child.id !== FIRST
		);

		const { batch } = historyOf(before, edited);

		expect(typesOf(batch.undo)).toEqual([
			`create:${FIRST}`,
			`create:${SUB}`,
			`link_evidence:${EVIDENCE}:${FIRST}`,
		]);
		expect(typesOf(batch.redo)).toEqual([
			`delete:${FIRST}`,
			`delete:${SUB}`,
			`unlink_evidence:${EVIDENCE}:${FIRST}`,
		]);
	});

	it("undoes a move by moving the element back", () => {
		const before = start();
		const edited = structuredClone(before);
		const [first, second] = edited.tree.children;
		const sub = first?.children.find((child) => child.id === SUB);
		if (!(first && second && sub)) {
			throw new Error("fixture changed");
		}
		first.children = first.children.filter((child) => child.id !== SUB);
		second.children.push(sub);

		const { batch } = historyOf(before, edited);

		expect(batch.undo).toEqual([
			{ type: "update", elementId: SUB, data: { parentId: FIRST } },
		]);
		expect(batch.redo).toEqual([
			{ type: "update", elementId: SUB, data: { parentId: SECOND } },
		]);
	});

	it("undoes a change of status", () => {
		const before = start();
		const edited = structuredClone(before);
		const second = edited.tree.children[1];
		if (!second) {
			throw new Error("fixture changed");
		}
		second.assertionStatus = "ASSUMED";

		const { batch } = historyOf(before, edited);

		expect(batch.undo).toEqual([
			{
				type: "update",
				elementId: SECOND,
				data: { assertionStatus: "ASSERTED" },
			},
		]);
		expect(batch.redo).toEqual([
			{
				type: "update",
				elementId: SECOND,
				data: { assertionStatus: "ASSUMED" },
			},
		]);
	});

	it("carries the name the server gave a claim made a counter-goal, and back", () => {
		const plain = documentOf([
			node(FIRST, "PROPERTY_CLAIM", "P1", {}, [
				node(COUNTER, "GOAL", "G2", { description: "Counter" }, []),
			]),
		]);
		const flagged = documentOf([
			node(FIRST, "PROPERTY_CLAIM", "P1", {}, [
				node(
					COUNTER,
					"GOAL",
					"G2",
					{ description: "Counter", isDefeater: true },
					[]
				),
			]),
		]);
		const readBack = documentOf([
			node(FIRST, "PROPERTY_CLAIM", "P1", {}, [
				node(
					COUNTER,
					"GOAL",
					"CG1",
					{ description: "Counter", isDefeater: true },
					[]
				),
			]),
		]);

		const on = historyOf(plain, flagged, readBack).batch;
		const off = historyOf(readBack, plain).batch;

		expect(on.undo).toEqual([
			{
				type: "update",
				elementId: COUNTER,
				data: { name: "G2", isDefeater: false },
			},
		]);
		expect(on.redo).toEqual([
			{
				type: "update",
				elementId: COUNTER,
				data: { name: "CG1", isDefeater: true },
			},
		]);
		expect(off.undo).toEqual([
			{
				type: "update",
				elementId: COUNTER,
				data: { name: "CG1", isDefeater: true },
			},
		]);
	});

	it("carries a placeholder marker the server took off when text was written", () => {
		const placeholder = documentOf([
			node(
				FIRST,
				"PROPERTY_CLAIM",
				"P1",
				{ description: "", isPlaceholder: true, placeholderHint: "Say it" },
				[]
			),
		]);
		const written = documentOf([
			node(FIRST, "PROPERTY_CLAIM", "P1", { description: "Written" }, []),
		]);

		const { batch } = historyOf(placeholder, written);

		expect(batch.undo).toEqual([
			{
				type: "update",
				elementId: FIRST,
				data: {
					description: "",
					isPlaceholder: true,
					placeholderHint: "Say it",
				},
			},
		]);
		expect(batch.redo).toEqual([
			{
				type: "update",
				elementId: FIRST,
				data: {
					description: "Written",
					isPlaceholder: false,
					placeholderHint: null,
				},
			},
		]);
	});

	it("undoes moving evidence from one claim to another with a link and an unlink", () => {
		const before = start();
		const edited = structuredClone(before);
		const [first, second] = edited.tree.children;
		if (!(first && second)) {
			throw new Error("fixture changed");
		}
		first.children = first.children.filter((child) => child.id !== EVIDENCE);

		const { batch } = historyOf(before, edited);

		expect(typesOf(batch.undo)).toEqual([`link_evidence:${EVIDENCE}:${FIRST}`]);
		expect(typesOf(batch.redo)).toEqual([
			`unlink_evidence:${EVIDENCE}:${FIRST}`,
		]);
	});

	it("keeps only what the edit touched when the server's document differs elsewhere", () => {
		const before = start();
		const edited = structuredClone(before);
		const second = edited.tree.children[1];
		if (!second) {
			throw new Error("fixture changed");
		}
		second.assertionStatus = "ASSUMED";
		const readBack = structuredClone(edited);
		const first = readBack.tree.children[0];
		if (!first) {
			throw new Error("fixture changed");
		}
		first.description = "Somebody else changed this";

		const { batch } = historyOf(before, edited, readBack);

		expect(typesOf(batch.undo)).toEqual([`update:${SECOND}`]);
		expect(typesOf(batch.redo)).toEqual([`update:${SECOND}`]);
	});

	it("sets a challenge's target again on undo when the edit deleted the target", () => {
		const before = documentOf([
			node(FIRST, "PROPERTY_CLAIM", "P1", {}, []),
			node(SECOND, "PROPERTY_CLAIM", "P2", {}, [
				node(COUNTER, "GOAL", "CG1", {
					isDefeater: true,
					defeatsElementId: FIRST,
				}),
			]),
		]);
		const edited = structuredClone(before);
		edited.tree.children = edited.tree.children.filter(
			(child) => child.id !== FIRST
		);
		const cleared = structuredClone(edited);
		const challenge = cleared.tree.children[0]?.children[0];
		if (!challenge) {
			throw new Error("fixture changed");
		}
		challenge.defeatsElementId = undefined;

		const { batch } = historyOf(before, edited, cleared);

		expect(batch.undo).toEqual([
			expect.objectContaining({ type: "create", elementId: FIRST }),
			{
				type: "update",
				elementId: COUNTER,
				data: { defeatsElementId: FIRST },
			},
		]);
		expect(batch.redo).toEqual([
			{ type: "delete", elementId: FIRST },
			{
				type: "update",
				elementId: COUNTER,
				data: { defeatsElementId: null },
			},
		]);
	});

	it("holds every kind of change of one edit together", () => {
		const before = start();
		const edited = structuredClone(before);
		const [first, second] = edited.tree.children;
		if (!(first && second)) {
			throw new Error("fixture changed");
		}
		first.children = [];
		second.assertionStatus = "NEEDS_SUPPORT";
		second.children.push(node(COUNTER, "GOAL", "CG1", { isDefeater: true }));

		const { batch } = historyOf(before, edited);

		expect(typesOf(batch.undo).sort()).toEqual(
			[
				`create:${SUB}`,
				`link_evidence:${EVIDENCE}:${FIRST}`,
				`update:${SECOND}`,
				`delete:${COUNTER}`,
			].sort()
		);
		expect(typesOf(batch.redo).sort()).toEqual(
			[
				`delete:${SUB}`,
				`unlink_evidence:${EVIDENCE}:${FIRST}`,
				`update:${SECOND}`,
				`create:${COUNTER}`,
			].sort()
		);
	});

	it("records nothing for an edit that changed nothing", () => {
		const entry = buildJsonEditHistory({
			applied: [],
			before: start(),
			after: start(),
			caseId: CASE_ID,
			description: "JSON editor",
		});

		expect(entry).toBeNull();
	});
});
