import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "@/components/ui/tooltip";

function renderTip(onClick?: () => void, delayDuration = 50) {
	return render(
		<TooltipProvider>
			<Tooltip delayDuration={delayDuration}>
				<TooltipTrigger asChild>
					<button onClick={onClick} type="button">
						Save
					</button>
				</TooltipTrigger>
				<TooltipContent>Save your changes</TooltipContent>
			</Tooltip>
			<button type="button">Elsewhere</button>
		</TooltipProvider>
	);
}

const trigger = () => screen.getByRole("button", { name: "Save" });
const shownTip = () => screen.findByRole("tooltip");

describe("Tooltip", () => {
	it("shows after the delay when the trigger is hovered, not before", async () => {
		const user = userEvent.setup();
		renderTip(undefined, 300);

		await user.hover(trigger());
		expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

		expect(await screen.findByRole("tooltip")).toHaveTextContent("Save your changes");
	});

	it("shows both the title and description when a disabled button is hovered", async () => {
		const user = userEvent.setup();
		render(
			<TooltipProvider delayDuration={0}>
				<Tooltip>
					<TooltipTrigger asChild>
						<button disabled type="button">Save</button>
					</TooltipTrigger>
					<TooltipContent align="start" side="bottom" sideOffset={10}>
						<strong>Cannot save</strong>
						<p>Enter a name first</p>
					</TooltipContent>
				</Tooltip>
			</TooltipProvider>
		);

		await user.hover(trigger());

		const tooltip = await shownTip();
		expect(tooltip).toHaveTextContent("Cannot save");
		expect(tooltip).toHaveTextContent("Enter a name first");
	});

	it("shows when the trigger is focused from the keyboard", async () => {
		const user = userEvent.setup();
		renderTip();

		await user.tab();

		expect(await shownTip()).toHaveTextContent("Save your changes");
	});

	it("describes the trigger while it shows", async () => {
		const user = userEvent.setup();
		renderTip();

		await user.tab();
		await shownTip();

		expect(trigger()).toHaveAccessibleDescription("Save your changes");
	});

	it("hides when the pointer leaves the trigger", async () => {
		const user = userEvent.setup();
		renderTip();

		await user.hover(trigger());
		await shownTip();
		const away = screen.getByRole("button", { name: "Elsewhere" });
		await user.pointer({ coords: { clientX: 500, clientY: 500 }, target: away });
		await user.pointer({ coords: { clientX: 600, clientY: 600 }, target: away });

		await waitFor(() =>
			expect(screen.queryByRole("tooltip")).not.toBeInTheDocument()
		);
	});

	it("hides when focus moves away", async () => {
		const user = userEvent.setup();
		renderTip();

		await user.tab();
		await shownTip();
		await user.tab();

		await waitFor(() =>
			expect(screen.queryByRole("tooltip")).not.toBeInTheDocument()
		);
	});

	it("hides on Escape while focus stays on the trigger", async () => {
		const user = userEvent.setup();
		renderTip();

		await user.tab();
		await shownTip();
		await user.keyboard("{Escape}");

		await waitFor(() =>
			expect(screen.queryByRole("tooltip")).not.toBeInTheDocument()
		);
		expect(trigger()).toHaveFocus();
	});

	it("hides when the trigger is pressed and still runs the trigger's action", async () => {
		const user = userEvent.setup();
		const onClick = vi.fn();
		renderTip(onClick);

		await user.hover(trigger());
		await shownTip();
		await user.click(trigger());

		expect(onClick).toHaveBeenCalledTimes(1);
		await waitFor(() =>
			expect(screen.queryByRole("tooltip")).not.toBeInTheDocument()
		);
	});

	it("leaves the trigger's own role and name alone", async () => {
		const user = userEvent.setup();
		renderTip();

		await user.tab();
		await shownTip();

		expect(trigger()).toHaveAccessibleName("Save");
	});

	it("throws when rendered outside a TooltipProvider", () => {
		const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);

		expect(() =>
			render(
				<Tooltip>
					<TooltipTrigger>Save</TooltipTrigger>
					<TooltipContent>Tip</TooltipContent>
				</Tooltip>
			)
		).toThrow();

		spy.mockRestore();
	});
});
