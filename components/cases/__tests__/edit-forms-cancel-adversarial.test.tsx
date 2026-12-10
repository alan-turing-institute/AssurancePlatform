import { render } from "@testing-library/react";
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	type Mock,
	vi,
} from "vitest";
import type { CommentResponse } from "@/lib/services/comment-service";
import {
	LEAVES_FORM_UNSENT,
	pressButton,
	SENDS_FORM,
	stubFetchOk,
} from "@/src/__tests__/utils/form-cancel-kit";
import useStore from "@/store/store";
import CommentsEditForm from "../comments-edit-form";
import NotesEditForm from "../notes-edit-form";

const note: CommentResponse = {
	id: "n1",
	author: "jane",
	authorId: "u1",
	content: "Original text",
	createdAt: "2026-01-02T00:00:00.000Z",
};

const node = { type: "goal", data: { id: 1 } };
const CANCEL = /cancel/i;
const SAVE = /save/i;

describe("comment and note edit forms: Cancel does not save", () => {
	let fetchMock: Mock;

	beforeEach(() => {
		fetchMock = stubFetchOk({ ...note, content: "Changed" });
		useStore.setState({ caseNotes: [note], nodeComments: [note] });
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("Cancel on a note edit closes the editor without a save request", async () => {
		const setEdit = vi.fn();
		render(<NotesEditForm note={note} setEdit={setEdit} />);

		expect(await pressButton(CANCEL)).toEqual(LEAVES_FORM_UNSENT);

		expect(setEdit).toHaveBeenCalledWith(false);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("Save on a note edit still sends the save request", async () => {
		render(<NotesEditForm note={note} setEdit={vi.fn()} />);

		expect(await pressButton(SAVE)).toEqual(SENDS_FORM);

		expect(fetchMock).toHaveBeenCalledWith(
			"/api/comments/n1",
			expect.objectContaining({ method: "PUT" })
		);
	});

	it("Cancel on a comment edit closes the editor without a save request", async () => {
		const setEdit = vi.fn();
		render(<CommentsEditForm comment={note} node={node} setEdit={setEdit} />);

		expect(await pressButton(CANCEL)).toEqual(LEAVES_FORM_UNSENT);

		expect(setEdit).toHaveBeenCalledWith(false);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("Save on a comment edit still sends the save request", async () => {
		render(<CommentsEditForm comment={note} node={node} setEdit={vi.fn()} />);

		expect(await pressButton(SAVE)).toEqual(SENDS_FORM);

		expect(fetchMock).toHaveBeenCalledWith(
			"/api/comments/n1",
			expect.objectContaining({ method: "PUT" })
		);
	});
});
