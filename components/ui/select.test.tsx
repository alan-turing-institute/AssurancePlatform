import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectLabel,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";

type RootProps = Partial<React.ComponentProps<typeof Select>>;
type TriggerProps = Partial<React.ComponentProps<typeof SelectTrigger>>;

function SelectUnderTest({
	rootProps,
	triggerProps,
}: {
	rootProps?: RootProps;
	triggerProps?: TriggerProps;
}) {
	return (
		<Select {...rootProps}>
			<SelectTrigger id="fruit" {...triggerProps}>
				<SelectValue placeholder="Pick a fruit" />
			</SelectTrigger>
			<SelectContent>
				<SelectGroup>
					<SelectLabel>Fruit</SelectLabel>
					<SelectItem value="apple">Apple</SelectItem>
					<SelectItem value="banana">Banana</SelectItem>
					<SelectItem disabled value="cherry">
						Cherry
					</SelectItem>
					<SelectItem value="date">Date</SelectItem>
				</SelectGroup>
			</SelectContent>
		</Select>
	);
}

function renderSelect(rootProps?: RootProps, triggerProps?: TriggerProps) {
	return render(
		<>
			<Label htmlFor="fruit">Favourite</Label>
			<SelectUnderTest rootProps={rootProps} triggerProps={triggerProps} />
			<p id="hint">Choose one</p>
		</>
	);
}

const trigger = () => screen.getByRole("combobox", { name: "Favourite" });
const option = (name: string) => screen.getByRole("option", { name });

async function openList(user: ReturnType<typeof userEvent.setup>) {
	await user.click(trigger());
	return screen.findByRole("listbox");
}

describe("Select", () => {
	it("is a combobox named by its label, closed at first", () => {
		renderSelect();

		expect(trigger()).toHaveAttribute("aria-expanded", "false");
		expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
	});

	it("is named by its aria-label when it has one", () => {
		render(<SelectUnderTest triggerProps={{ "aria-label": "Fruit choice" }} />);

		expect(screen.getByRole("combobox", { name: "Fruit choice" })).toBeInTheDocument();
	});

	it.each([
		["undefined", undefined],
		["an empty string", ""],
	])("shows the placeholder with %s as the value", (_label, value) => {
		renderSelect({ value });

		expect(trigger()).toHaveTextContent("Pick a fruit");
	});

	it("shows the matching item's text and follows a controlled value", () => {
		const { rerender } = renderSelect({ value: "banana" });
		expect(trigger()).toHaveTextContent("Banana");

		rerender(
			<>
				<Label htmlFor="fruit">Favourite</Label>
				<SelectUnderTest rootProps={{ value: "date" }} />
			</>
		);

		expect(trigger()).toHaveTextContent("Date");
	});

	it("shows the default value's text", () => {
		renderSelect({ defaultValue: "apple" });

		expect(trigger()).toHaveTextContent("Apple");
	});

	it("opens on click and reports it, listing options with the current one selected", async () => {
		const user = userEvent.setup();
		const onOpenChange = vi.fn();
		renderSelect({ value: "banana", onOpenChange });

		const opener = trigger();
		await openList(user);

		expect(onOpenChange).toHaveBeenCalledWith(true);
		expect(opener).toHaveAttribute("aria-expanded", "true");
		expect(screen.getAllByRole("option")).toHaveLength(4);
		expect(option("Banana")).toHaveAttribute("aria-selected", "true");
		expect(option("Apple")).toHaveAttribute("aria-selected", "false");
	});

	it.each(["{Enter}", " ", "{ArrowDown}", "{ArrowUp}"])(
		"opens with %j on the focused trigger",
		async (key) => {
			const user = userEvent.setup();
			const onOpenChange = vi.fn();
			renderSelect({ onOpenChange });

			trigger().focus();
			await user.keyboard(key);

			expect(await screen.findByRole("listbox")).toBeInTheDocument();
			expect(onOpenChange).toHaveBeenCalledWith(true);
		}
	);

	it("chooses an option by click: reports the value, closes, shows it and refocuses the trigger", async () => {
		const user = userEvent.setup();
		const onValueChange = vi.fn();
		renderSelect({ onValueChange });

		await openList(user);
		await user.click(option("Banana"));

		expect(onValueChange).toHaveBeenCalledExactlyOnceWith("banana");
		await waitFor(() =>
			expect(screen.queryByRole("listbox")).not.toBeInTheDocument()
		);
		expect(trigger()).toHaveTextContent("Banana");
		expect(trigger()).toHaveFocus();
	});

	it("chooses the focused option with Enter", async () => {
		const user = userEvent.setup();
		const onValueChange = vi.fn();
		renderSelect({ onValueChange });

		trigger().focus();
		await user.keyboard("{ArrowDown}");
		await screen.findByRole("listbox");
		await user.keyboard("{ArrowDown}{Enter}");

		expect(onValueChange).toHaveBeenCalledTimes(1);
		await waitFor(() =>
			expect(screen.queryByRole("listbox")).not.toBeInTheDocument()
		);
		expect(trigger()).toHaveFocus();
	});

	it("moves between options with the arrow keys and typed letters", async () => {
		const user = userEvent.setup();
		renderSelect({ value: "apple" });

		await openList(user);
		await waitFor(() => expect(option("Apple")).toHaveFocus());
		await user.keyboard("{ArrowDown}");
		expect(option("Banana")).toHaveFocus();
		await user.keyboard("{ArrowUp}");
		expect(option("Apple")).toHaveFocus();
		await user.keyboard("d");
		expect(option("Date")).toHaveFocus();
	});

	it("closes on Escape without changing the value and refocuses the trigger", async () => {
		const user = userEvent.setup();
		const onValueChange = vi.fn();
		renderSelect({ value: "apple", onValueChange });

		await openList(user);
		await user.keyboard("{Escape}");

		await waitFor(() =>
			expect(screen.queryByRole("listbox")).not.toBeInTheDocument()
		);
		expect(onValueChange).not.toHaveBeenCalled();
		expect(trigger()).toHaveTextContent("Apple");
		expect(trigger()).toHaveFocus();
	});

	it("closes on a press outside without changing the value", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		const onValueChange = vi.fn();
		renderSelect({ value: "apple", onValueChange });

		await openList(user);
		await user.pointer({ keys: "[MouseLeft]", target: document.documentElement });

		await waitFor(() =>
			expect(screen.queryByRole("listbox")).not.toBeInTheDocument()
		);
		expect(onValueChange).not.toHaveBeenCalled();
	});

	it("does not open when disabled", async () => {
		const user = userEvent.setup();
		renderSelect({ disabled: true });

		await user.click(trigger());

		expect(trigger()).toBeDisabled();
		expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
	});

	it("does not let a disabled item be chosen", async () => {
		const user = userEvent.setup();
		const onValueChange = vi.fn();
		renderSelect({ onValueChange });

		await openList(user);
		await user.click(option("Cherry"));

		expect(option("Cherry")).toHaveAttribute("aria-disabled", "true");
		expect(onValueChange).not.toHaveBeenCalled();
		expect(screen.getByRole("listbox")).toBeInTheDocument();
	});

	it("groups options under the label's text", async () => {
		const user = userEvent.setup();
		renderSelect();

		await openList(user);

		expect(screen.getByRole("group", { name: "Fruit" })).toContainElement(
			option("Apple")
		);
	});

	it("passes aria-describedby and aria-invalid to the combobox", () => {
		renderSelect(undefined, { "aria-describedby": "hint", "aria-invalid": true });

		expect(trigger()).toHaveAccessibleDescription("Choose one");
		expect(trigger()).toBeInvalid();
	});

	it("closes only the list when Escape is pressed inside a dialog, leaving the dialog open", async () => {
		const user = userEvent.setup();
		render(<InDialog />);
		const opener = screen.getByRole("combobox", { name: "Fruit choice" });

		await user.click(opener);
		await screen.findByRole("listbox");
		await user.keyboard("{Escape}");

		await waitFor(() =>
			expect(screen.queryByRole("listbox")).not.toBeInTheDocument()
		);
		expect(screen.getByRole("dialog", { name: "Pick" })).toBeInTheDocument();
	});
});

function InDialog() {
	const [open, setOpen] = useState(true);
	return (
		<Dialog onOpenChange={setOpen} open={open}>
			<DialogContent>
				<DialogTitle>Pick</DialogTitle>
				<DialogDescription>Pick a fruit.</DialogDescription>
				<SelectUnderTest triggerProps={{ "aria-label": "Fruit choice" }} />
			</DialogContent>
		</Dialog>
	);
}
