import { renderHook, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ElementChange } from "@/lib/case/tree-diff";
import { server } from "@/src/__tests__/mocks/server";
import useHistoryStore from "@/store/history-store";
import useStore from "@/store/store";
import type { HistoryEntry } from "@/types/history";
import { useHistory } from "../use-history";

const toasts = vi.hoisted(() => ({
	toastError: vi.fn(),
	toastSuccess: vi.fn(),
}));

vi.mock("@/lib/toast", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/toast")>();
	return { ...actual, ...toasts };
});

const CASE_ID = "case-1";
const BATCH_PATH = `/api/cases/${CASE_ID}/batch`;
const CASE_PATH = `/api/cases/${CASE_ID}`;
const ELEMENT_ID = "00000000-0000-4000-8000-000000000002";

const undoChanges: ElementChange[] = [
	{ type: "delete", elementId: ELEMENT_ID },
];
const redoChanges: ElementChange[] = [
	{
		type: "update",
		elementId: ELEMENT_ID,
		data: { description: "Again" },
	},
];

const entry: HistoryEntry = {
	id: "entry-1",
	timestamp: 0,
	description: "JSON editor: 1 created, 0 updated, 0 deleted",
	commands: [
		{
			type: "batch",
			elementId: CASE_ID,
			elementType: "case",
			before: null,
			after: null,
			batch: { caseId: CASE_ID, undo: undoChanges, redo: redoChanges },
		},
	],
};

/** The request bodies the batch route has been sent. */
function serveBatch(answer: () => Response) {
	const bodies: unknown[] = [];
	let refetches = 0;
	server.use(
		http.post(BATCH_PATH, async ({ request }) => {
			bodies.push(await request.json());
			return answer();
		}),
		http.get(CASE_PATH, () => {
			refetches += 1;
			return HttpResponse.json({ id: CASE_ID, name: "Case" });
		})
	);
	return { bodies, refetches: () => refetches };
}

function stacks() {
	const { undoStack, redoStack } = useHistoryStore.getState();
	return { undo: undoStack.length, redo: redoStack.length };
}

beforeEach(() => {
	toasts.toastError.mockReset();
	toasts.toastSuccess.mockReset();
	useStore.setState({
		assuranceCase: { id: CASE_ID, name: "Case" } as never,
	});
	useHistoryStore.setState({
		caseId: CASE_ID,
		undoStack: [entry],
		redoStack: [],
		isApplying: false,
	});
});

describe("Undo of a batch command", () => {
	it("sends the undo changes to the case's batch route and moves the step to the redo list", async () => {
		const served = serveBatch(() => HttpResponse.json({ success: true }));
		const { result } = renderHook(() => useHistory());

		await act(() => result.current.undo());

		expect(served.bodies).toEqual([{ changes: undoChanges }]);
		expect(stacks()).toEqual({ undo: 0, redo: 1 });
		expect(toasts.toastSuccess).toHaveBeenCalled();
	});

	it("says why a refusal failed, reads the case again and drops the step", async () => {
		const served = serveBatch(() =>
			HttpResponse.json(
				{ error: "Element x not found in this case" },
				{ status: 400 }
			)
		);
		const { result } = renderHook(() => useHistory());

		await act(() => result.current.undo());

		expect(toasts.toastError).toHaveBeenCalledWith(
			expect.stringContaining("Undo failed: Element x not found in this case")
		);
		await waitFor(() => expect(served.refetches()).toBe(1));
		expect(stacks()).toEqual({ undo: 0, redo: 0 });
	});

	it("keeps the step on its list when the connection is lost", async () => {
		server.use(http.post(BATCH_PATH, () => HttpResponse.error()));
		const { result } = renderHook(() => useHistory());

		await act(() => result.current.undo());

		expect(toasts.toastError).toHaveBeenCalledWith(
			expect.stringContaining(
				"Undo could not be confirmed: the connection or the server failed. The step is still on the list, so you can try again."
			)
		);
		expect(stacks()).toEqual({ undo: 1, redo: 0 });
	});

	it("keeps the step on its list when the server fails", async () => {
		const served = serveBatch(() =>
			HttpResponse.json(
				{ error: "Failed to apply batch update" },
				{ status: 500 }
			)
		);
		const { result } = renderHook(() => useHistory());

		await act(() => result.current.undo());

		expect(stacks()).toEqual({ undo: 1, redo: 0 });
		expect(served.refetches()).toBe(0);
	});
});

describe("Redo of a batch command", () => {
	beforeEach(() => {
		useHistoryStore.setState({ undoStack: [], redoStack: [entry] });
	});

	it("sends the redo changes and moves the step back to the undo list", async () => {
		const served = serveBatch(() => HttpResponse.json({ success: true }));
		const { result } = renderHook(() => useHistory());

		await act(() => result.current.redo());

		expect(served.bodies).toEqual([{ changes: redoChanges }]);
		expect(stacks()).toEqual({ undo: 1, redo: 0 });
	});

	it("says why a refusal failed and drops the step", async () => {
		serveBatch(() =>
			HttpResponse.json({ error: "The case has no goal" }, { status: 422 })
		);
		const { result } = renderHook(() => useHistory());

		await act(() => result.current.redo());

		expect(toasts.toastError).toHaveBeenCalledWith(
			expect.stringContaining("Redo failed: The case has no goal")
		);
		expect(stacks()).toEqual({ undo: 0, redo: 0 });
	});

	it("keeps the step on its list when the connection is lost", async () => {
		server.use(http.post(BATCH_PATH, () => HttpResponse.error()));
		const { result } = renderHook(() => useHistory());

		await act(() => result.current.redo());

		expect(stacks()).toEqual({ undo: 0, redo: 1 });
	});
});

describe("Undo of a single-element command", () => {
	it("also reports a refusal from the element routes", async () => {
		useHistoryStore.setState({
			undoStack: [
				{
					...entry,
					commands: [
						{
							type: "delete",
							elementId: ELEMENT_ID,
							elementType: "property_claim",
							before: null,
							after: null,
						},
					],
				},
			],
		});
		server.use(
			http.post(`/api/elements/${ELEMENT_ID}/restore`, () =>
				HttpResponse.json(
					{ error: "Cannot restore: parent element is deleted" },
					{ status: 400 }
				)
			),
			http.get(CASE_PATH, () => HttpResponse.json({ id: CASE_ID }))
		);
		const { result } = renderHook(() => useHistory());

		await act(() => result.current.undo());

		expect(toasts.toastError).toHaveBeenCalledWith(
			expect.stringContaining("Cannot restore: parent element is deleted")
		);
		expect(stacks()).toEqual({ undo: 0, redo: 0 });
	});
});
