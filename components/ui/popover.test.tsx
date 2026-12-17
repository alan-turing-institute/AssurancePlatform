import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import {
	Popover,
	PopoverAnchor,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";

interface HarnessProps {
	contentProps?: Partial<React.ComponentProps<typeof PopoverContent>>;
	modal?: boolean;
	onOpenChange?: (open: boolean) => void;
}

function Harness({ contentProps, modal, onOpenChange }: HarnessProps) {
	const [open, setOpen] = useState(false);
	return (
		<>
			<button type="button">Page button</button>
			<Popover
				modal={modal}
				onOpenChange={(next) => {
					onOpenChange?.(next);
					setOpen(next);
				}}
				open={open}
			>
				<PopoverTrigger asChild>
					<button type="button">Settings</button>
				</PopoverTrigger>
				<PopoverContent aria-label="Case settings" {...contentProps}>
					<input aria-label="Case name" />
					<button type="button">Apply</button>
				</PopoverContent>
			</Popover>
		</>
	);
}

const trigger = () => screen.getByRole("button", { name: "Settings" });
const panel = () => screen.getByRole("dialog", { name: "Case settings" });

describe("Popover", () => {
	it("marks the trigger as a dialog opener, collapsed at first", () => {
		render(<Harness />);

		expect(trigger()).toHaveAttribute("aria-haspopup", "dialog");
		expect(trigger()).toHaveAttribute("aria-expanded", "false");
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	});

	it("opens on click, reports it, and names the content by aria-label", async () => {
		const user = userEvent.setup();
		const onOpenChange = vi.fn();
		render(<Harness onOpenChange={onOpenChange} />);

		await user.click(trigger());

		expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(true);
		expect(trigger()).toHaveAttribute("aria-expanded", "true");
		expect(panel()).toBeInTheDocument();
	});

	it("closes when the trigger is clicked again", async () => {
		const user = userEvent.setup();
		const onOpenChange = vi.fn();
		render(<Harness onOpenChange={onOpenChange} />);

		await user.click(trigger());
		await user.click(trigger());

		expect(onOpenChange).toHaveBeenLastCalledWith(false);
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		expect(trigger()).toHaveAttribute("aria-expanded", "false");
	});

	it("moves focus into the content on open", async () => {
		const user = userEvent.setup();
		render(<Harness />);

		await user.click(trigger());

		expect(panel()).toContainElement(document.activeElement as HTMLElement);
	});

	it("leaves focus where it was when onOpenAutoFocus prevents the default", async () => {
		const user = userEvent.setup();
		render(
			<Harness contentProps={{ onOpenAutoFocus: (e) => e.preventDefault() }} />
		);

		await user.click(trigger());

		expect(panel()).not.toContainElement(document.activeElement as HTMLElement);
	});

	it("closes on Escape and returns focus to the trigger", async () => {
		const user = userEvent.setup();
		render(<Harness />);

		await user.click(trigger());
		await user.keyboard("{Escape}");

		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		expect(trigger()).toHaveFocus();
	});

	it("closes on a press outside", async () => {
		const user = userEvent.setup();
		render(<Harness />);

		await user.click(trigger());
		await user.click(screen.getByRole("button", { name: "Page button" }));

		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	});

	it("stays open on an outside press when onPointerDownOutside prevents the default", async () => {
		const user = userEvent.setup();
		render(
			<Harness
				contentProps={{ onPointerDownOutside: (e) => e.preventDefault() }}
			/>
		);

		await user.click(trigger());
		await user.click(screen.getByRole("button", { name: "Page button" }));

		expect(panel()).toBeInTheDocument();
	});

	it("does not close on a press inside the content", async () => {
		const user = userEvent.setup();
		render(<Harness />);

		await user.click(trigger());
		await user.click(screen.getByRole("button", { name: "Apply" }));

		expect(panel()).toBeInTheDocument();
	});

	it("hides the rest of the page and keeps Tab inside when modal", async () => {
		const user = userEvent.setup();
		render(<Harness modal />);

		await user.click(trigger());

		expect(screen.queryByRole("button", { name: "Page button" })).not.toBeInTheDocument();
		for (let i = 0; i < 4; i++) {
			await user.tab();
			expect(panel()).toContainElement(document.activeElement as HTMLElement);
		}
	});

	it("leaves the rest of the page reachable when not modal", async () => {
		const user = userEvent.setup();
		render(<Harness />);

		await user.click(trigger());

		expect(screen.getByRole("button", { name: "Page button" })).toBeInTheDocument();
	});

	it("closes when focus moves outside and it is not modal", async () => {
		const user = userEvent.setup();
		render(<Harness />);

		await user.click(trigger());
		screen.getByRole("button", { name: "Page button" }).focus();

		await vi.waitFor(() =>
			expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
		);
	});

	it("opens against an anchor with no trigger element", () => {
		render(
			<Popover open>
				<PopoverAnchor virtualRef={{ current: document.body }} />
				<PopoverContent aria-label="Suggestions">
					<p>First suggestion</p>
				</PopoverContent>
			</Popover>
		);

		expect(screen.getByRole("dialog", { name: "Suggestions" })).toHaveTextContent(
			"First suggestion"
		);
	});
});
