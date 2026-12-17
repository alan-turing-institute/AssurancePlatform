import { Close as PopoverClose } from "@radix-ui/react-popover";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import ActionTooltip from "@/components/ui/action-tooltip";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";

const SLOW = { timeout: 3000 };

function renderTip(onClick?: () => void) {
	return render(
		<>
			<ActionTooltip label="Save your changes">
				<button aria-label="Save" onClick={onClick} type="button">
					S
				</button>
			</ActionTooltip>
			<button type="button">Elsewhere</button>
		</>
	);
}

const control = () => screen.getByRole("button", { name: "Save" });

describe("ActionTooltip", () => {
	it("keeps the wrapped control with its own name", () => {
		renderTip();

		expect(control()).toBeInTheDocument();
		expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
	});

	it("shows the label after a delay when the control is hovered", async () => {
		const user = userEvent.setup();
		renderTip();

		await user.hover(control());
		expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

		expect(await screen.findByRole("tooltip", {}, SLOW)).toHaveTextContent(
			"Save your changes"
		);
	});

	it("shows the label at once when the control is focused with Tab", async () => {
		const user = userEvent.setup();
		renderTip();

		await user.tab();

		expect(control()).toHaveFocus();
		expect(screen.getByRole("tooltip")).toHaveTextContent("Save your changes");
	});

	it("describes the control with the label while the tooltip shows", async () => {
		const user = userEvent.setup();
		renderTip();

		expect(control()).toHaveAccessibleDescription("");
		await user.tab();

		expect(control()).toHaveAccessibleDescription("Save your changes");
	});

	it("hides on Escape and leaves focus on the control", async () => {
		const user = userEvent.setup();
		renderTip();
		await user.tab();

		await user.keyboard("{Escape}");

		expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
		expect(control()).toHaveFocus();
	});

	it("hides when the pointer leaves the control", async () => {
		const user = userEvent.setup();
		renderTip();
		// jsdom has no layout; give the control a real box so the pointer can leave it.
		vi.spyOn(control(), "getBoundingClientRect").mockReturnValue(
			new DOMRect(100, 100, 40, 20)
		);
		await user.pointer({
			target: control(),
			coords: { clientX: 110, clientY: 110 },
		});
		await screen.findByRole("tooltip", {}, SLOW);

		await user.pointer({
			target: screen.getByRole("button", { name: "Elsewhere" }),
			coords: { clientX: 600, clientY: 600 },
		});

		await waitFor(() =>
			expect(screen.queryByRole("tooltip")).not.toBeInTheDocument()
		);
	});

	it("hides when focus moves to another control", async () => {
		const user = userEvent.setup();
		renderTip();
		await user.tab();
		expect(screen.getByRole("tooltip")).toBeInTheDocument();

		await user.tab();

		expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
	});

	it("hides on click and still runs the control's own click handler once", async () => {
		const user = userEvent.setup();
		const onClick = vi.fn();
		renderTip(onClick);
		await user.tab();
		expect(screen.getByRole("tooltip")).toBeInTheDocument();

		await user.click(control());

		expect(onClick).toHaveBeenCalledTimes(1);
		expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
	});

	it("hides on Enter and still runs the click handler once", async () => {
		const user = userEvent.setup();
		const onClick = vi.fn();
		renderTip(onClick);
		await user.tab();

		await user.keyboard("{Enter}");

		expect(onClick).toHaveBeenCalledTimes(1);
		expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
	});

	it("passes a ref through to the wrapped control", () => {
		const ref = createRef<HTMLButtonElement>();
		render(
			<ActionTooltip label="Save" ref={ref}>
				<button type="button">Save</button>
			</ActionTooltip>
		);

		expect(ref.current).toBe(screen.getByRole("button", { name: "Save" }));
	});
});

function PopoverAroundTooltip() {
	return (
		<Popover>
			<PopoverTrigger asChild>
				<ActionTooltip label="Add a node">
					<button type="button">Add</button>
				</ActionTooltip>
			</PopoverTrigger>
			<PopoverContent>
				<button type="button">Pick one</button>
			</PopoverContent>
		</Popover>
	);
}

describe("ActionTooltip as the trigger of a popover", () => {
	it("opens the popover when the control is activated", async () => {
		const user = userEvent.setup();
		render(<PopoverAroundTooltip />);

		await user.click(screen.getByRole("button", { name: "Add" }));

		expect(
			await screen.findByRole("button", { name: "Pick one" })
		).toBeInTheDocument();
	});

	it("opens the popover from the keyboard", async () => {
		const user = userEvent.setup();
		render(<PopoverAroundTooltip />);

		await user.tab();
		await user.keyboard("{Enter}");

		expect(
			await screen.findByRole("button", { name: "Pick one" })
		).toBeInTheDocument();
	});

	it("returns focus to the control when Escape closes the popover", async () => {
		const user = userEvent.setup();
		render(<PopoverAroundTooltip />);
		const trigger = screen.getByRole("button", { name: "Add" });
		await user.click(trigger);
		await screen.findByRole("button", { name: "Pick one" });

		await user.keyboard("{Escape}");

		expect(screen.queryByRole("button", { name: "Pick one" })).toBeNull();
		expect(trigger).toHaveFocus();
	});

	it("returns focus to the control when an item inside closes the popover", async () => {
		const user = userEvent.setup();
		render(
			<Popover>
				<PopoverTrigger asChild>
					<ActionTooltip label="Add a node">
						<button type="button">Add</button>
					</ActionTooltip>
				</PopoverTrigger>
				<PopoverContent>
					<PopoverCloseButton />
				</PopoverContent>
			</Popover>
		);
		const trigger = screen.getByRole("button", { name: "Add" });
		await user.click(trigger);

		await user.click(await screen.findByRole("button", { name: "Done" }));

		expect(trigger).toHaveFocus();
	});
});

function PopoverCloseButton() {
	return (
		<PopoverClose asChild>
			<button type="button">Done</button>
		</PopoverClose>
	);
}
