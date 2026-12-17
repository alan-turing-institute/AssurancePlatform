import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	applyRedo,
	applyUndo,
	recordUpdate,
} from "@/lib/services/history-service";
import useHistoryStore from "@/store/history-store";
import { mockAuth } from "../utils/auth-helpers";
import {
	content,
	editAsJson,
	exported,
	removeNode,
	twoClaimCase,
} from "../utils/json-undo-kit";
import { putElement, stored } from "../utils/placeholder-kit";

/**
 * Undo and Redo across a diagram edit, a JSON-editor edit and another diagram
 * edit, sent to the real routes in the order the history applies them.
 */

vi.mock("@/lib/auth/validate-session", () => ({
	validateSession: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/services/sse-connection-manager", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("@/lib/services/sse-connection-manager")
	>()),
	emitSSEEvent: vi.fn(),
}));

afterEach(() => {
	vi.unstubAllGlobals();
});

const ELEMENT_URL = /^\/api\/elements\/([^/]+)$/;
const BATCH_URL = /^\/api\/cases\/([^/]+)\/batch$/;

/** Sends the history's requests to the element and batch route handlers. */
function routeHistoryRequests(): void {
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string, init?: RequestInit) => {
			const elementId = ELEMENT_URL.exec(url)?.[1];
			if (elementId && init?.method === "PUT") {
				return await putElement(elementId, JSON.parse(String(init.body)));
			}
			const caseId = BATCH_URL.exec(url)?.[1];
			if (!caseId) {
				return new Response("{}", { status: 404 });
			}
			const { POST } = await import("@/app/api/cases/[id]/batch/route");
			return await POST(
				new NextRequest(`http://localhost:3000${url}`, {
					method: "POST",
					body: init?.body,
					headers: init?.headers,
				}),
				{ params: Promise.resolve({ id: caseId }) }
			);
		})
	);
}

/** A text change made on the diagram, recorded as the edit dialog records it. */
async function diagramEdit(elementId: string, description: string) {
	const before = await stored(elementId);
	const response = await putElement(elementId, { description });
	if (response.status !== 200) {
		throw new Error(`the diagram edit answered ${response.status}`);
	}
	recordUpdate(
		elementId,
		"property_claim",
		{ name: before.name, description: before.description },
		{ name: before.name, description }
	);
}

/** Undoes the newest step as the Undo button does. */
async function undoOnce(): Promise<void> {
	const store = useHistoryStore.getState();
	const entry = store.popUndo();
	if (!entry) {
		throw new Error("nothing to undo");
	}
	for (const command of [...entry.commands].reverse()) {
		await applyUndo(command);
	}
	store.pushRedo(entry);
}

/** Redoes the newest undone step as the Redo button does. */
async function redoOnce(): Promise<void> {
	const store = useHistoryStore.getState();
	const entry = store.popRedo();
	if (!entry) {
		throw new Error("nothing to redo");
	}
	for (const command of entry.commands) {
		await applyRedo(command);
	}
	store.pushUndo(entry);
}

describe("Undo across diagram and JSON-editor edits", () => {
	it("undone in order returns the case to where it started, and redone in order to where it ended", async () => {
		const world = await twoClaimCase();
		await mockAuth(world.owner.id, world.owner.username, world.owner.email);
		routeHistoryRequests();
		useHistoryStore.setState({
			caseId: world.kase.id,
			undoStack: [],
			redoStack: [],
			isApplying: false,
		});
		const original = content(await exported(world.owner.id, world.kase.id));

		await diagramEdit(world.first.id, "First claim, edited on the diagram");
		const { step } = await editAsJson(world.owner.id, world.kase.id, (tree) =>
			removeNode(tree, world.first.id)
		);
		useHistoryStore.getState().recordOperation({
			id: "json-edit",
			timestamp: Date.now(),
			description: "JSON editor edit",
			commands: [
				{
					type: "batch",
					elementId: world.kase.id,
					elementType: "case",
					before: null,
					after: null,
					batch: { caseId: world.kase.id, ...step },
				},
			],
		});
		await diagramEdit(world.second.id, "Second claim, edited on the diagram");
		const ended = content(await exported(world.owner.id, world.kase.id));

		await undoOnce();
		await undoOnce();
		await undoOnce();
		expect(content(await exported(world.owner.id, world.kase.id))).toEqual(
			original
		);

		await redoOnce();
		await redoOnce();
		await redoOnce();
		expect(content(await exported(world.owner.id, world.kase.id))).toEqual(
			ended
		);
	});
});
