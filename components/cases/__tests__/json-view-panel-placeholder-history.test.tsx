import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ElementChange } from "@/lib/case/tree-diff";
import { toast } from "@/lib/toast";
import useHistoryStore from "@/store/history-store";
import useStore from "@/store/store";
import type { HistoryCommand } from "@/types/history";
import JsonViewPanel from "../json-view-panel";

const ROOT_ID = "11111111-1111-4111-8111-111111111111";
const CLAIM_ID = "22222222-2222-4222-8222-222222222222";
const HINT = "Describe your top-level assurance goal";
const APPLY_PATTERN = /^Apply$/;
const SLOW_WAIT_MS = 5000;

type Kind = "CASE" | "PATTERN";

interface DocNode {
	children: DocNode[];
	description: string;
	id: string;
	inSandbox: boolean;
	isPlaceholder?: boolean;
	name: string;
	placeholderHint?: string;
	type: string;
}

interface Doc {
	case: { description: string; kind: Kind; name: string };
	exportedAt: string;
	tree: DocNode;
	version: "1.1";
}

function docFor(kind: Kind, tree: DocNode): Doc {
	return {
		version: "1.1",
		exportedAt: "2026-11-02T10:00:00.000Z",
		case: { name: "Test", description: "A case", kind },
		tree,
	};
}

/** The top-level goal as a blank start leaves it: a placeholder with a hint. */
function placeholderGoal(description = ""): DocNode {
	return {
		id: ROOT_ID,
		type: "GOAL",
		name: "G1",
		description,
		isPlaceholder: true,
		placeholderHint: HINT,
		inSandbox: false,
		children: [],
	};
}

/** A goal that is not a placeholder. */
function plainGoal(description: string, children: DocNode[] = []): DocNode {
	return {
		id: ROOT_ID,
		type: "GOAL",
		name: "G1",
		description,
		inSandbox: false,
		children,
	};
}

function claim(markers: Partial<DocNode> = {}): DocNode {
	return {
		id: CLAIM_ID,
		type: "PROPERTY_CLAIM",
		name: "P1",
		description: "Operators are trained",
		inSandbox: false,
		children: [],
		...markers,
	};
}

let served: Doc = docFor("CASE", placeholderGoal());
let unreadable = false;

vi.mock("@/actions/export-case", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/actions/export-case")>();
	return {
		...actual,
		exportCase: vi.fn(async () =>
			unreadable
				? { error: "The case could not be read" }
				: { data: structuredClone(served) }
		),
	};
});

vi.mock("@/lib/case", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/case")>();
	return { ...actual, fetchAndRefreshCase: vi.fn(async () => null) };
});

vi.mock("@/lib/toast", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/toast")>();
	return { ...actual, toast: vi.fn() };
});

function showCase(kind: Kind): void {
	useStore.setState({
		assuranceCase: {
			id: "case-1",
			name: "Test",
			type: "assurance-case",
			permissions: "manage",
			createdDate: new Date().toISOString(),
			comments: [],
			kind,
		},
	});
}

const fetchMock = vi.fn();
let afterBatch: Doc | null = null;
let unreadableAfterBatch = false;

beforeEach(() => {
	fetchMock.mockReset();
	unreadable = false;
	unreadableAfterBatch = false;
	afterBatch = null;
	fetchMock.mockImplementation((url: string) => {
		// Once the batch is applied, the server holds the edited case.
		if (String(url).endsWith("/batch") && afterBatch) {
			served = afterBatch;
			unreadable = unreadableAfterBatch;
		}
		return Promise.resolve({
			ok: true,
			json: () =>
				Promise.resolve({ summary: { created: 0, updated: 1, deleted: 0 } }),
		} as Response);
	});
	vi.stubGlobal("fetch", fetchMock);
	vi.mocked(toast).mockClear();
	useHistoryStore.setState({
		caseId: null,
		undoStack: [],
		redoStack: [],
		isApplying: false,
	});
});

afterEach(() => {
	vi.unstubAllGlobals();
});

/**
 * Opens the JSON editor on `served`, replaces its text with `edited` and
 * applies it. The server then holds `readBack`, which is `edited` unless a
 * document is given.
 */
async function applyEditedDocument(
	edited: Doc,
	readBack: Doc = edited
): Promise<void> {
	afterBatch = readBack;
	const user = userEvent.setup();
	render(<JsonViewPanel isOpen={true} onClose={vi.fn()} />);
	const content = await waitFor(() => {
		const element = document.querySelector(".cm-content");
		expect(element?.textContent).toContain("G1");
		return element as HTMLElement;
	});

	await user.click(content);
	await user.keyboard("{Control>}a{/Control}");
	// Paste, not keyboard(): the text is full of braces.
	await user.paste(JSON.stringify(edited, null, 2));
	// Apply enables once the debounced validation has run: it can outlast the
	// default wait on a slow machine.
	await waitFor(
		() => {
			expect(screen.getByRole("button", { name: APPLY_PATTERN })).toBeEnabled();
		},
		{ timeout: SLOW_WAIT_MS }
	);
	await user.click(screen.getByRole("button", { name: APPLY_PATTERN }));
}

/** Applies the edit and waits for the entry it records. */
async function applyAndRecord(edited: Doc, readBack: Doc = edited) {
	await applyEditedDocument(edited, readBack);
	await waitFor(
		() => {
			expect(useHistoryStore.getState().undoStack).toHaveLength(1);
		},
		{ timeout: SLOW_WAIT_MS }
	);
}

/** The one batch command the edit recorded: the changes that undo it and redo it. */
function recordedBatch(): NonNullable<HistoryCommand["batch"]> {
	const entry = useHistoryStore.getState().undoStack.at(-1);
	const batch = entry?.commands[0]?.batch;
	if (!batch) {
		throw new Error("The JSON editor recorded no batch command");
	}
	return batch;
}

/** The data of the update to `elementId` in a list of changes. */
function updateData(
	changes: ElementChange[],
	elementId = ROOT_ID
): Record<string, unknown> {
	const change = changes.find(
		(c) => c.type === "update" && c.elementId === elementId
	);
	if (change?.type !== "update") {
		throw new Error("The list holds no update for that element");
	}
	return { ...change.data };
}

describe("the JSON editor's history for a placeholder goal in a case", () => {
	beforeEach(() => {
		served = docFor("CASE", placeholderGoal());
		showCase("CASE");
	});

	const written = () => docFor("CASE", placeholderGoal("The system is safe"));
	// The server takes the marker off a placeholder that has been written to.
	const readBack = () => docFor("CASE", plainGoal("The system is safe"));

	it("sends only the text to the batch route, leaving the marker for the server to take off", async () => {
		await applyAndRecord(written(), readBack());

		const batch = fetchMock.mock.calls.find(([url]) =>
			String(url).endsWith("/batch")
		);
		const body = JSON.parse((batch?.[1] as RequestInit).body as string);
		expect(body.changes).toEqual([
			{
				type: "update",
				elementId: ROOT_ID,
				data: { description: "The system is safe" },
			},
		]);
	});

	it("records one batch command for the whole edit", async () => {
		await applyAndRecord(written(), readBack());

		const entry = useHistoryStore.getState().undoStack.at(-1);
		expect(entry?.commands).toHaveLength(1);
		expect(entry?.commands[0]).toMatchObject({
			type: "batch",
			batch: { caseId: "case-1" },
		});
	});

	it("puts the placeholder, with its hint and empty text, back on Undo", async () => {
		await applyAndRecord(written(), readBack());

		expect(updateData(recordedBatch().undo)).toEqual({
			description: "",
			isPlaceholder: true,
			placeholderHint: HINT,
		});
	});

	it("writes the text with the marker off on Redo, as the server left it", async () => {
		await applyAndRecord(written(), readBack());

		expect(updateData(recordedBatch().redo)).toEqual({
			description: "The system is safe",
			isPlaceholder: false,
			placeholderHint: null,
		});
	});

	it("restores a marker the document switched off on Undo", async () => {
		await applyAndRecord(docFor("CASE", plainGoal("")));

		expect(updateData(recordedBatch().undo)).toMatchObject({
			isPlaceholder: true,
			placeholderHint: HINT,
		});
		expect(updateData(recordedBatch().redo)).toMatchObject({
			isPlaceholder: false,
		});
	});

	it("records nothing and says so when the case cannot be read back", async () => {
		unreadableAfterBatch = true;
		await applyEditedDocument(written(), readBack());
		await waitFor(
			() => {
				expect(
					vi
						.mocked(toast)
						.mock.calls.some(([opts]) =>
							opts.title?.includes("cannot be undone")
						)
				).toBe(true);
			},
			{ timeout: SLOW_WAIT_MS }
		);

		expect(useHistoryStore.getState().undoStack).toHaveLength(0);
	});
});

describe("the JSON editor's history for text written to a placeholder goal in a pattern", () => {
	it("leaves the marker on, so neither Undo nor Redo touches it", async () => {
		served = docFor("PATTERN", placeholderGoal());
		showCase("PATTERN");
		await applyAndRecord(docFor("PATTERN", placeholderGoal("An example goal")));

		expect(updateData(recordedBatch().undo)).toEqual({ description: "" });
		expect(updateData(recordedBatch().redo)).toEqual({
			description: "An example goal",
		});
	});
});

describe("the JSON editor's history for marking an element that has text", () => {
	it("switches the marker off on Undo and on again on Redo", async () => {
		served = docFor("CASE", plainGoal("The system is safe", [claim()]));
		showCase("CASE");
		await applyAndRecord(
			docFor(
				"CASE",
				plainGoal("The system is safe", [
					claim({
						isPlaceholder: true,
						placeholderHint: "Check this against the audit",
					}),
				])
			)
		);

		expect(updateData(recordedBatch().undo, CLAIM_ID)).toMatchObject({
			isPlaceholder: false,
		});
		expect(updateData(recordedBatch().redo, CLAIM_ID)).toMatchObject({
			isPlaceholder: true,
			placeholderHint: "Check this against the audit",
		});
	});
});
