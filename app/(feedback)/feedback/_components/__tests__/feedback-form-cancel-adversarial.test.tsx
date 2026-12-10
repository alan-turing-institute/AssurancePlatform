import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
	LEAVES_FORM_UNSENT,
	pressButton,
	SENDS_FORM,
} from "@/src/__tests__/utils/form-cancel-kit";
import { FeedbackForm } from "../feedback-form";

const CANCEL = /cancel/i;
const SUBMIT = /submit/i;
const NAME = /^name/i;
const EMAIL = /email address/i;
const FEEDBACK = /your feedback/i;

describe("feedback form buttons say whether they submit", () => {
	it("Cancel is a plain button and does not submit the form", async () => {
		render(<FeedbackForm />);

		expect(await pressButton(CANCEL)).toEqual(LEAVES_FORM_UNSENT);
	});

	it("Submit still submits a filled-in form", async () => {
		render(<FeedbackForm />);
		const user = userEvent.setup();
		await user.type(screen.getByRole("textbox", { name: NAME }), "Kai");
		await user.type(
			screen.getByRole("textbox", { name: EMAIL }),
			"kai@example.com"
		);
		await user.type(
			screen.getByRole("textbox", { name: FEEDBACK }),
			"Works well"
		);

		expect(await pressButton(SUBMIT)).toEqual(SENDS_FORM);
	});
});
