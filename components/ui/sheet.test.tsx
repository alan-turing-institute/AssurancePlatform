import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
} from "@/components/ui/sheet";

interface HarnessProps {
	contentProps?: Partial<React.ComponentProps<typeof SheetContent>>;
	modal?: boolean;
	onOpenChange?: (open: boolean) => void;
	startOpen?: boolean;
}

function Harness({
	contentProps,
	modal,
	onOpenChange,
	startOpen = true,
}: HarnessProps) {
	const [open, setOpen] = useState(startOpen);
	return (
		<>
			<button onClick={() => setOpen(true)} type="button">
				Show panel
			</button>
			<Sheet
				modal={modal}
				onOpenChange={(next) => {
					onOpenChange?.(next);
					setOpen(next);
				}}
				open={open}
			>
				<SheetContent {...contentProps}>
					<SheetHeader>
						<SheetTitle>Comments</SheetTitle>
						<SheetDescription>All comments on this case.</SheetDescription>
					</SheetHeader>
					<input aria-label="Reply" />
				</SheetContent>
			</Sheet>
		</>
	);
}

const sheet = () => screen.getByRole("dialog", { name: "Comments" });
const opener = () => screen.getByRole("button", { name: "Show panel" });

describe("Sheet", () => {
	it("is a dialog named by its title", () => {
		render(<Harness />);

		expect(sheet()).toBeInTheDocument();
	});

	it("has no accessible description although the description text is shown", () => {
		render(<Harness />);

		expect(sheet()).toHaveAccessibleDescription("");
		expect(screen.getByText("All comments on this case.")).toBeInTheDocument();
	});

	it("has a Close button that closes it and reports false", async () => {
		const user = userEvent.setup();
		const onOpenChange = vi.fn();
		render(<Harness onOpenChange={onOpenChange} />);

		await user.click(screen.getByRole("button", { name: "Close" }));

		expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	});

	it("closes on Escape", async () => {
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
			<Harness contentProps={{ onEscapeKeyDown: (e) => e.preventDefault() }} />
		);

		await user.keyboard("{Escape}");

		expect(sheet()).toBeInTheDocument();
	});

	it("moves focus inside and keeps Tab inside when modal", async () => {
		const user = userEvent.setup();
		render(<Harness />);

		expect(sheet()).toContainElement(document.activeElement as HTMLElement);
		for (let i = 0; i < 5; i++) {
			await user.tab();
			expect(sheet()).toContainElement(document.activeElement as HTMLElement);
		}
	});

	it("closes on a press outside when modal", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		render(<Harness />);

		await user.pointer({ keys: "[MouseLeft]", target: document.documentElement });

		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	});

	it("hides the rest of the page from assistive technology when modal", () => {
		render(<Harness />);

		expect(screen.queryByRole("button", { name: "Show panel" })).not.toBeInTheDocument();
	});

	it("leaves the page reachable when not modal", () => {
		render(<Harness modal={false} />);

		expect(opener()).toBeInTheDocument();
		expect(sheet()).toBeInTheDocument();
	});

	it("lets the page be used while open and stays open when not modal and outside presses are prevented", async () => {
		const user = userEvent.setup();
		const onClick = vi.fn();
		render(
			<>
				<button onClick={onClick} type="button">
					Page action
				</button>
				<Harness
					contentProps={{ onInteractOutside: (e) => e.preventDefault() }}
					modal={false}
				/>
			</>
		);

		await user.click(screen.getByRole("button", { name: "Page action" }));

		expect(onClick).toHaveBeenCalledTimes(1);
		expect(sheet()).toBeInTheDocument();
	});

	it("keeps focus where onCloseAutoFocus puts it", async () => {
		const user = userEvent.setup();
		render(
			<>
				<button type="button">Elsewhere</button>
				<Harness
					contentProps={{
						onCloseAutoFocus: (e) => {
							e.preventDefault();
							screen.getByRole("button", { name: "Elsewhere" }).focus();
						},
					}}
				/>
			</>
		);

		await user.keyboard("{Escape}");

		expect(screen.getByRole("button", { name: "Elsewhere" })).toHaveFocus();
	});

	it("shows the footer's content inside the open sheet", () => {
		render(
			<Sheet open>
				<SheetContent>
					<SheetTitle>Comments</SheetTitle>
					<SheetFooter>
						<button type="button">Save notes</button>
					</SheetFooter>
				</SheetContent>
			</Sheet>
		);

		expect(
			within(screen.getByRole("dialog", { name: "Comments" })).getByRole(
				"button",
				{ name: "Save notes" }
			)
		).toBeInTheDocument();
	});

	it("puts nothing in the page when closed", () => {
		render(<Harness startOpen={false} />);

		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		expect(screen.queryByText("Comments")).not.toBeInTheDocument();
		expect(opener()).toBeInTheDocument();
	});
});
