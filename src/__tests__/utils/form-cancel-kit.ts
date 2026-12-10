/**
 * Helpers for checking whether a form's buttons submit it: Cancel should leave
 * the form unsent, and the submit button should still send it.
 */
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type Mock, vi } from "vitest";

/** What pressing a button did, as seen from the page. */
export interface ButtonPress {
	/** Whether the button sits inside a form element. */
	inForm: boolean;
	/** How many form submit events the press caused. */
	submits: number;
	/** The button's own type attribute, or null when it has none. */
	type: string | null;
}

/** A press of a button that says it does not submit, and does not. */
export const LEAVES_FORM_UNSENT: ButtonPress = {
	inForm: true,
	type: "button",
	submits: 0,
};

/** A press of a button that says it submits, and does so once. */
export const SENDS_FORM: ButtonPress = {
	inForm: true,
	type: "submit",
	submits: 1,
};

/** Replaces fetch with a stub that answers every request with `body`. */
export function stubFetchOk(body: unknown): Mock {
	const fetchMock = vi.fn().mockResolvedValue({
		ok: true,
		json: async () => body,
	});
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

/** Lets pending validation and request promises run. */
function settle(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 20));
}

/**
 * Presses the button with the given name and reports where it sat, its type
 * attribute, and how many submit events the press caused (counted before any
 * handler can cancel them).
 */
export async function pressButton(name: RegExp): Promise<ButtonPress> {
	const button = screen.getByRole("button", { name });
	const inForm = button.closest("form") !== null;
	const type = button.getAttribute("type");
	let submits = 0;
	const onSubmit = () => {
		submits += 1;
	};
	document.addEventListener("submit", onSubmit, true);
	try {
		await userEvent.click(button);
		await settle();
	} finally {
		document.removeEventListener("submit", onSubmit, true);
	}
	return { inForm, type, submits };
}
