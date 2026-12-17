import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { Textarea } from "@/components/ui/textarea";

describe("Textarea", () => {
	it("accepts typing and reports each change through onChange and onInput", async () => {
		const onChange = vi.fn();
		const onInput = vi.fn();
		render(<Textarea aria-label="Comment" onChange={onChange} onInput={onInput} />);

		await userEvent.type(screen.getByRole("textbox", { name: "Comment" }), "hey");

		expect(onChange).toHaveBeenCalledTimes(3);
		expect(onInput).toHaveBeenCalledTimes(3);
		expect(screen.getByRole("textbox", { name: "Comment" })).toHaveValue("hey");
	});

	it("adds a new line on Enter and does not submit the form", async () => {
		const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
		render(
			<form onSubmit={onSubmit}>
				<Textarea aria-label="Comment" />
				<button type="submit">Send</button>
			</form>
		);

		await userEvent.type(screen.getByLabelText("Comment"), "a{Enter}b");

		expect(screen.getByLabelText("Comment")).toHaveValue("a\nb");
		expect(onSubmit).not.toHaveBeenCalled();
	});

	it("is skipped by Tab and cannot be typed in when disabled", async () => {
		const user = userEvent.setup();
		render(
			<>
				<Textarea aria-label="Locked" defaultValue="x" disabled />
				<button type="button">Next</button>
			</>
		);

		await user.tab();
		await user.type(screen.getByLabelText("Locked"), "yz");

		expect(screen.getByRole("button", { name: "Next" })).toHaveFocus();
		expect(screen.getByLabelText("Locked")).toHaveValue("x");
	});

	it("can be focused but not changed when read-only", async () => {
		const user = userEvent.setup();
		render(<Textarea aria-label="Fixed" defaultValue="x" readOnly />);

		await user.tab();
		await user.keyboard("yz");

		expect(screen.getByLabelText("Fixed")).toHaveFocus();
		expect(screen.getByLabelText("Fixed")).toHaveValue("x");
	});

	it("passes native attributes through and stops typing at maxLength", async () => {
		render(
			<Textarea
				aria-describedby="hint"
				aria-label="Notes"
				id="notes"
				maxLength={4}
				placeholder="Write here"
				rows={7}
			/>
		);

		const box = screen.getByRole("textbox", { name: "Notes" });
		await userEvent.type(box, "abcdefg");

		expect(box).toHaveValue("abcd");
		expect(box).toHaveAttribute("placeholder", "Write here");
		expect(box).toHaveAttribute("rows", "7");
		expect(box).toHaveAttribute("id", "notes");
		expect(box).toHaveAttribute("aria-describedby", "hint");
	});

	it("lets a caller focus it through a ref", () => {
		const ref = createRef<HTMLTextAreaElement>();
		render(<Textarea aria-label="Focus me" ref={ref} />);

		ref.current?.focus();

		expect(screen.getByLabelText("Focus me")).toHaveFocus();
	});
});
