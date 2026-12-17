import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { Label } from "@/components/ui/label";

describe("Label", () => {
	it("names the control with the matching id and focuses it when clicked", async () => {
		render(
			<>
				<Label htmlFor="title">Title</Label>
				<input id="title" type="text" />
			</>
		);

		await userEvent.click(screen.getByText("Title"));

		expect(screen.getByRole("textbox", { name: "Title" })).toHaveFocus();
	});

	it("toggles a checkbox when clicked", async () => {
		render(
			<>
				<Label htmlFor="agree">I agree</Label>
				<input id="agree" type="checkbox" />
			</>
		);

		await userEvent.click(screen.getByText("I agree"));

		expect(screen.getByRole("checkbox", { name: "I agree" })).toBeChecked();
	});

	it("can name a group of controls through aria-labelledby", () => {
		render(
			<>
				<Label id="start-from">Start from</Label>
				<div aria-labelledby="start-from" role="radiogroup" />
			</>
		);

		expect(
			screen.getByRole("radiogroup", { name: "Start from" })
		).toBeInTheDocument();
	});

	it("does not start a text selection when its text is double-clicked", async () => {
		const prevented: boolean[] = [];
		const record = (e: MouseEvent) => prevented.push(e.defaultPrevented);
		document.addEventListener("mousedown", record);
		render(<Label htmlFor="x">Double me</Label>);

		await userEvent.dblClick(screen.getByText("Double me"));
		document.removeEventListener("mousedown", record);

		expect(prevented).toEqual([false, true]);
	});
});
