import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";

interface HarnessProps {
	actionDisabled?: boolean;
	cancelDisabled?: boolean;
	contentProps?: Partial<React.ComponentProps<typeof AlertDialogContent>>;
	onAction?: (e: React.MouseEvent<HTMLButtonElement>) => void;
	onOpenChange?: (open: boolean) => void;
	startOpen?: boolean;
}

function Harness({
	actionDisabled,
	cancelDisabled,
	contentProps,
	onAction,
	onOpenChange,
	startOpen = true,
}: HarnessProps) {
	const [open, setOpen] = useState(startOpen);
	return (
		<>
			<button onClick={() => setOpen(true)} type="button">
				Delete case
			</button>
			<AlertDialog
				onOpenChange={(next) => {
					onOpenChange?.(next);
					setOpen(next);
				}}
				open={open}
			>
				<AlertDialogContent {...contentProps}>
					<AlertDialogHeader>
						<AlertDialogTitle>Delete this case?</AlertDialogTitle>
						<AlertDialogDescription>This cannot be undone.</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={cancelDisabled}>Keep</AlertDialogCancel>
						<AlertDialogAction disabled={actionDisabled} onClick={onAction}>
							Delete
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
}

const alert = () => screen.getByRole("alertdialog", { name: "Delete this case?" });
const cancel = () => screen.getByRole("button", { name: "Keep" });
const action = () => screen.getByRole("button", { name: "Delete" });

describe("AlertDialog", () => {
	it("is an alertdialog named by its title and described by its description", () => {
		render(<Harness />);

		expect(alert()).toHaveAccessibleDescription("This cannot be undone.");
	});

	it("focuses Cancel when it opens", () => {
		render(<Harness />);

		expect(cancel()).toHaveFocus();
	});

	it("keeps Tab and Shift+Tab inside, cycling between its buttons", async () => {
		const user = userEvent.setup();
		render(<Harness />);

		await user.tab();
		expect(action()).toHaveFocus();
		await user.tab();
		expect(cancel()).toHaveFocus();
		await user.tab({ shift: true });
		expect(action()).toHaveFocus();
		await user.tab({ shift: true });
		expect(cancel()).toHaveFocus();
	});

	it("closes on Escape and reports false", async () => {
		const user = userEvent.setup();
		const onOpenChange = vi.fn();
		render(<Harness onOpenChange={onOpenChange} />);

		await user.keyboard("{Escape}");

		expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
		expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
	});

	it("does not close on a press outside", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		const onOpenChange = vi.fn();
		render(<Harness onOpenChange={onOpenChange} />);

		await user.pointer({ keys: "[MouseLeft]", target: document.documentElement });

		expect(onOpenChange).not.toHaveBeenCalled();
		expect(alert()).toBeInTheDocument();
	});

	it("closes when Cancel is pressed and reports false", async () => {
		const user = userEvent.setup();
		const onOpenChange = vi.fn();
		render(<Harness onOpenChange={onOpenChange} />);

		await user.click(cancel());

		expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
		expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
	});

	it("runs the action's onClick and then closes", async () => {
		const user = userEvent.setup();
		const onAction = vi.fn();
		render(<Harness onAction={onAction} />);

		await user.click(action());

		expect(onAction).toHaveBeenCalledTimes(1);
		expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
	});

	it("stays open when the action's onClick prevents the default", async () => {
		const user = userEvent.setup();
		const onAction = vi.fn((e: React.MouseEvent) => e.preventDefault());
		render(<Harness onAction={onAction} />);

		await user.click(action());

		expect(onAction).toHaveBeenCalledTimes(1);
		expect(alert()).toBeInTheDocument();
	});

	it("ignores presses on a disabled Action and stays open", async () => {
		const user = userEvent.setup();
		const onAction = vi.fn();
		render(<Harness actionDisabled onAction={onAction} />);

		await user.click(action());

		expect(action()).toBeDisabled();
		expect(onAction).not.toHaveBeenCalled();
		expect(alert()).toBeInTheDocument();
	});

	it("ignores presses on a disabled Cancel and stays open", async () => {
		const user = userEvent.setup();
		const onOpenChange = vi.fn();
		render(<Harness cancelDisabled onOpenChange={onOpenChange} />);

		await user.click(cancel());

		expect(cancel()).toBeDisabled();
		expect(onOpenChange).not.toHaveBeenCalled();
		expect(alert()).toBeInTheDocument();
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
		const opener = screen.getByRole("button", { name: "Delete case" });

		await user.click(opener);

		expect(seen).toEqual([opener]);
	});

	it("keeps focus where onCloseAutoFocus puts it", async () => {
		const user = userEvent.setup();
		render(
			<Harness
				contentProps={{
					onCloseAutoFocus: (e) => {
						e.preventDefault();
						screen.getByRole("button", { name: "Delete case" }).focus();
					},
				}}
			/>
		);

		await user.click(cancel());

		expect(screen.getByRole("button", { name: "Delete case" })).toHaveFocus();
	});

	it("hides the rest of the page from assistive technology while open", () => {
		render(<Harness />);

		expect(
			screen.queryByRole("button", { name: "Delete case" })
		).not.toBeInTheDocument();
	});

	it("puts nothing in the page when closed", () => {
		render(<Harness startOpen={false} />);

		expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
		expect(screen.queryByText("Delete this case?")).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Keep" })).not.toBeInTheDocument();
	});
});
