import { renderHook } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toastError } from "@/lib/toast";
import { server } from "@/src/__tests__/mocks/server";
import useHistoryStore from "@/store/history-store";
import useStore from "@/store/store";
import type { HistoryEntry } from "@/types/history";
import { useHistory } from "../use-history";

/** What the person is told when an undo or redo fails, by kind of failure. */

vi.mock("@/lib/toast", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/toast")>()),
	toastError: vi.fn(),
	toastSuccess: vi.fn(),
}));

const CASE = "case-messages";
const ELEMENT_ID = "00000000-0000-4000-8000-0000000000aa";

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

function answerBatchWith(status: number, error: string) {
	server.use(
		http.post(`/api/cases/${CASE}/batch`, () =>
			HttpResponse.json({ error }, { status })
		),
		http.get(`/api/cases/${CASE}`, () => HttpResponse.json({ id: CASE }))
	);
}

beforeEach(() => {
	vi.mocked(toastError).mockClear();
	useStore.setState({ assuranceCase: { id: CASE } as never });
	useHistoryStore.setState({
		caseId: CASE,
		undoStack: [step],
		redoStack: [],
		isApplying: false,
	});
});

describe("the message of a failed undo", () => {
	it("says the step is kept after a failure on the server's side", async () => {
		answerBatchWith(503, "Unavailable");
		const { result } = renderHook(() => useHistory());

		await act(() => result.current.undo());

		expect(toastError).toHaveBeenCalledWith(
			"Undo could not be confirmed: the connection or the server failed. The step is still on the list, so you can try again."
		);
	});

	it("tells the person to sign in again after a 401, and says the step is kept", async () => {
		answerBatchWith(401, "Unauthorised");
		const { result } = renderHook(() => useHistory());

		await act(() => result.current.undo());

		const message = vi.mocked(toastError).mock.calls[0]?.[0];
		expect(message).toContain("sign in again");
		expect(message).toContain("The step is still on the list");
	});

	it.each([
		404, 409,
	])("explains a dropped step without an element id after %s", async (status) => {
		answerBatchWith(status, `Element ${ELEMENT_ID} not found`);
		const { result } = renderHook(() => useHistory());

		await act(() => result.current.undo());

		expect(toastError).toHaveBeenCalledWith(
			"This step can no longer be undone: something it depends on has been changed or removed since."
		);
	});

	it("keeps the server's own words for any other refusal", async () => {
		answerBatchWith(
			400,
			"Element P1 cannot be brought back as a different type"
		);
		const { result } = renderHook(() => useHistory());

		await act(() => result.current.undo());

		expect(toastError).toHaveBeenCalledWith(
			"Undo failed: Element P1 cannot be brought back as a different type"
		);
	});
});

describe("the message of a failed redo", () => {
	it("uses the redo form for a dropped step", async () => {
		useHistoryStore.setState({ undoStack: [], redoStack: [step] });
		answerBatchWith(409, "Case has been modified by another user");
		const { result } = renderHook(() => useHistory());

		await act(() => result.current.redo());

		expect(toastError).toHaveBeenCalledWith(
			"This step can no longer be redone: something it depends on has been changed or removed since."
		);
	});
});
