import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@/components/ui/dialog";

type ContentProps = Partial<React.ComponentProps<typeof DialogContent>>;

function Harness({
	onOpenChange,
	contentProps,
	startOpen = true,
}: {
	onOpenChange?: (open: boolean) => void;
	contentProps?: ContentProps;
	startOpen?: boolean;
}) {
	const [open, setOpen] = useState(startOpen);
	return (
		<>
			<button onClick={() => setOpen(true)} type="button">
				Open it
			</button>
			<button type="button">Outside action</button>
			<Dialog
				onOpenChange={(next) => {
					onOpenChange?.(next);
					setOpen(next);
				}}
				open={open}
			>
				<DialogContent {...contentProps}>
					<DialogHeader>
						<DialogTitle>Edit item</DialogTitle>
						<DialogDescription>Change the item details.</DialogDescription>
					</DialogHeader>
					<input aria-label="Name" />
					<DialogFooter>
						<DialogClose asChild>
							<button type="button">Cancel</button>
						</DialogClose>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}

const dialog = () => screen.getByRole("dialog", { name: "Edit item" });

describe("Dialog", () => {
	it("is a dialog named by its title and described by its description", () => {
		render(<Harness />);

		expect(dialog()).toHaveAccessibleDescription("Change the item details.");
	});

	it("has a Close button that closes it and reports false", async () => {
		const user = userEvent.setup();
		const onOpenChange = vi.fn();
		render(<Harness onOpenChange={onOpenChange} />);

		await user.click(screen.getByRole("button", { name: "Close" }));

		expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	});

	it("moves focus inside when it opens", () => {
		render(<Harness />);

		expect(dialog()).toContainElement(document.activeElement as HTMLElement);
	});

	it("keeps Tab and Shift+Tab inside, cycling", async () => {
		const user = userEvent.setup();
		render(<Harness />);

		for (let i = 0; i < 6; i++) {
			await user.tab();
			expect(dialog()).toContainElement(document.activeElement as HTMLElement);
		}
		for (let i = 0; i < 6; i++) {
			await user.tab({ shift: true });
			expect(dialog()).toContainElement(document.activeElement as HTMLElement);
		}
	});

	it("closes on Escape and reports false", async () => {
		const user = userEvent.setup();
		const onOpenChange = vi.fn();
		render(<Harness onOpenChange={onOpenChange} />);

		await user.keyboard("{Escape}");

		expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	});

	it("stays open on Escape when onEscapeKeyDown prevents the default", async () => {
		const user = userEvent.setup();
		render(
			<Harness
				contentProps={{ onEscapeKeyDown: (e) => e.preventDefault() }}
			/>
		);

		await user.keyboard("{Escape}");

		expect(dialog()).toBeInTheDocument();
	});

	it("closes on a press outside the content", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		const onOpenChange = vi.fn();
		render(<Harness onOpenChange={onOpenChange} />);

		await user.pointer({ keys: "[MouseLeft]", target: document.documentElement });

		expect(onOpenChange).toHaveBeenCalledWith(false);
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	});

	it("stays open on an outside press when onInteractOutside prevents the default", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		render(
			<Harness
				contentProps={{ onInteractOutside: (e) => e.preventDefault() }}
			/>
		);

		await user.pointer({ keys: "[MouseLeft]", target: document.documentElement });

		expect(dialog()).toBeInTheDocument();
	});

	it("stays open on an outside press when onPointerDownOutside prevents the default", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		render(
			<Harness
				contentProps={{ onPointerDownOutside: (e) => e.preventDefault() }}
			/>
		);

		await user.pointer({ keys: "[MouseLeft]", target: document.documentElement });

		expect(dialog()).toBeInTheDocument();
	});

	it("does not close on a press inside the content", async () => {
		const user = userEvent.setup();
		render(<Harness />);

		await user.click(screen.getByRole("textbox", { name: "Name" }));

		expect(dialog()).toBeInTheDocument();
	});

	it("runs onOpenAutoFocus while the opener still has focus", async () => {
		const user = userEvent.setup();
		const seen: Array<Element | null> = [];
		render(
			<Harness
				contentProps={{ onOpenAutoFocus: () => seen.push(document.activeElement) }}
				startOpen={false}
			/>
		);
		const opener = screen.getByRole("button", { name: "Open it" });

		await user.click(opener);

		expect(seen).toEqual([opener]);
	});

	it("keeps focus on the element chosen in onCloseAutoFocus", async () => {
		const user = userEvent.setup();
		render(
			<Harness
				contentProps={{
					onCloseAutoFocus: (e) => {
						e.preventDefault();
						screen.getByRole("button", { name: "Outside action" }).focus();
					},
				}}
			/>
		);

		await user.keyboard("{Escape}");

		expect(screen.getByRole("button", { name: "Outside action" })).toHaveFocus();
	});

	it("returns focus to a DialogTrigger when it closes", async () => {
		const user = userEvent.setup();
		render(
			<Dialog>
				<DialogTrigger>Launch</DialogTrigger>
				<DialogContent>
					<DialogTitle>Edit item</DialogTitle>
					<DialogDescription>Details</DialogDescription>
				</DialogContent>
			</Dialog>
		);

		await user.click(screen.getByRole("button", { name: "Launch" }));
		expect(dialog()).toBeInTheDocument();
		await user.keyboard("{Escape}");

		expect(screen.getByRole("button", { name: "Launch" })).toHaveFocus();
	});

	it("names a DialogClose child by its own text and closes on it", async () => {
		const user = userEvent.setup();
		render(<Harness />);

		await user.click(screen.getByRole("button", { name: "Cancel" }));

		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	});

	it("hides the rest of the page from assistive technology while open", () => {
		render(<Harness />);

		expect(
			screen.queryByRole("button", { name: "Outside action" })
		).not.toBeInTheDocument();
	});

	it("puts nothing in the page when closed", () => {
		render(<Harness startOpen={false} />);

		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		expect(screen.queryByText("Edit item")).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Outside action" })).toBeInTheDocument();
	});
});
