import { renderHook } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { server } from "@/src/__tests__/mocks/server";
import useHistoryStore from "@/store/history-store";
import useStore from "@/store/store";
import type { HistoryEntry } from "@/types/history";
import { useHistory } from "../use-history";

/**
 * Which failed answers keep an undo or redo step for another try, and which
 * drop it and read the case again.
 */

vi.mock("@/lib/toast", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/toast")>()),
	toastError: vi.fn(),
	toastSuccess: vi.fn(),
}));

const CASE = "case-statuses";

const step: HistoryEntry = {
	id: "step",
	timestamp: 1,
	description: "JSON editor: 0 created, 1 updated, 0 deleted",
	commands: [
		{
			type: "batch",
			elementId: CASE,
			elementType: "case",
			before: null,
			after: null,
			batch: {
				caseId: CASE,
				undo: [{ type: "delete", elementId: "a" }],
				redo: [{ type: "delete", elementId: "b" }],
			},
		},
	],
};

let caseReads = 0;

/** Answers every batch request with `status`, and counts reads of the case. */
function answerBatchWith(status: number) {
	server.use(
		http.post(`/api/cases/${CASE}/batch`, () =>
			HttpResponse.json({ error: "Refused" }, { status })
		),
		http.get(`/api/cases/${CASE}`, () => {
			caseReads += 1;
			return HttpResponse.json({ id: CASE });
		})
	);
}

function listLengths() {
	const { undoStack, redoStack } = useHistoryStore.getState();
	return { undo: undoStack.length, redo: redoStack.length };
}

beforeEach(() => {
	caseReads = 0;
	useStore.setState({ assuranceCase: { id: CASE } as never });
	useHistoryStore.setState({
		caseId: CASE,
		undoStack: [step],
		redoStack: [],
		isApplying: false,
	});
});

/** A lost connection, 500 and 400 are covered beside the hook's other failures. */
const KEPT = [401, 408, 429, 502, 503] as const;
const DROPPED = [403, 404, 409] as const;

describe("a failed undo", () => {
	it.each(KEPT)("keeps the step on the undo list after %s", async (status) => {
		answerBatchWith(status);
		const { result } = renderHook(() => useHistory());

		await act(() => result.current.undo());

		expect(listLengths()).toEqual({ undo: 1, redo: 0 });
	});

	it.each(
		DROPPED
	)("drops the step and reads the case again after %s", async (status) => {
		answerBatchWith(status);
		const { result } = renderHook(() => useHistory());

		await act(() => result.current.undo());

		expect(listLengths()).toEqual({ undo: 0, redo: 0 });
		expect(caseReads).toBe(1);
	});
});

describe("a failed redo", () => {
	it.each(KEPT)("keeps the step on the redo list after %s", async (status) => {
		useHistoryStore.setState({ undoStack: [], redoStack: [step] });
		answerBatchWith(status);
		const { result } = renderHook(() => useHistory());

		await act(() => result.current.redo());

		expect(listLengths()).toEqual({ undo: 0, redo: 1 });
	});
});
