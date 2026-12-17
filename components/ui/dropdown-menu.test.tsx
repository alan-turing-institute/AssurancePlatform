import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "@/components/ui/tooltip";

interface Handlers {
	onClickEdit?: () => void;
	onSelectEdit?: () => void;
	onSelectLocked?: () => void;
}

function renderMenu({ onClickEdit, onSelectEdit, onSelectLocked }: Handlers = {}) {
	return render(
		<>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<button type="button">Actions</button>
				</DropdownMenuTrigger>
				<DropdownMenuContent>
					<DropdownMenuItem onClick={onClickEdit} onSelect={onSelectEdit}>
						Edit
					</DropdownMenuItem>
					<DropdownMenuItem disabled onSelect={onSelectLocked}>
						Locked
					</DropdownMenuItem>
					<DropdownMenuSeparator />
					<DropdownMenuItem>Remove</DropdownMenuItem>
					<DropdownMenuItem>Rename</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<button type="button">Page button</button>
		</>
	);
}

const trigger = () => screen.getByRole("button", { name: "Actions" });
const item = (name: string) => screen.getByRole("menuitem", { name });

describe("DropdownMenu", () => {
	it("keeps the trigger's own name and marks it as a menu opener", () => {
		renderMenu();

		expect(trigger()).toHaveAttribute("aria-haspopup", "menu");
		expect(trigger()).toHaveAttribute("aria-expanded", "false");
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
	});

	it("opens on click and lists the items, with a separator", async () => {
		const user = userEvent.setup();
		renderMenu();

		const opener = trigger();
		await user.click(opener);

		expect(opener).toHaveAttribute("aria-expanded", "true");
		expect(screen.getByRole("menu")).toBeInTheDocument();
		expect(screen.getAllByRole("menuitem")).toHaveLength(4);
		expect(screen.getByRole("separator")).toBeInTheDocument();
	});

	it.each(["{Enter}", " ", "{ArrowDown}"])(
		"opens with %j on the focused trigger, focusing the first item",
		async (key) => {
			const user = userEvent.setup();
			renderMenu();

			await user.tab();
			await user.keyboard(key);

			expect(screen.getByRole("menu")).toBeInTheDocument();
			await waitFor(() => expect(item("Edit")).toHaveFocus());
		}
	);

	it("moves focus with ArrowDown and ArrowUp, skipping disabled items", async () => {
		const user = userEvent.setup();
		renderMenu();

		await user.click(trigger());
		await user.keyboard("{ArrowDown}");
		await waitFor(() => expect(item("Edit")).toHaveFocus());
		await user.keyboard("{ArrowDown}");
		expect(item("Remove")).toHaveFocus();
		await user.keyboard("{ArrowUp}");
		expect(item("Edit")).toHaveFocus();
	});

	it("runs onSelect and onClick and closes when an item is clicked", async () => {
		const user = userEvent.setup();
		const handlers = { onClickEdit: vi.fn(), onSelectEdit: vi.fn() };
		renderMenu(handlers);

		await user.click(trigger());
		await user.click(item("Edit"));

		expect(handlers.onSelectEdit).toHaveBeenCalledTimes(1);
		expect(handlers.onClickEdit).toHaveBeenCalledTimes(1);
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
	});

	it.each(["{Enter}", " "])("chooses the focused item with %j and closes", async (key) => {
		const user = userEvent.setup();
		const onSelectEdit = vi.fn();
		renderMenu({ onSelectEdit });

		await user.tab();
		await user.keyboard("{ArrowDown}");
		await waitFor(() => expect(item("Edit")).toHaveFocus());
		await user.keyboard(key);

		expect(onSelectEdit).toHaveBeenCalledTimes(1);
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
	});

	it("marks a disabled item aria-disabled and ignores it, leaving the menu open", async () => {
		const user = userEvent.setup();
		const onSelectLocked = vi.fn();
		renderMenu({ onSelectLocked });

		await user.click(trigger());
		await user.click(item("Locked"));

		expect(item("Locked")).toHaveAttribute("aria-disabled", "true");
		expect(onSelectLocked).not.toHaveBeenCalled();
		expect(screen.getByRole("menu")).toBeInTheDocument();
	});

	it("closes on Escape and returns focus to the trigger", async () => {
		const user = userEvent.setup();
		renderMenu();

		await user.click(trigger());
		await user.keyboard("{Escape}");

		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
		expect(trigger()).toHaveFocus();
	});

	it("closes on a press outside the menu", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		renderMenu();

		await user.click(trigger());
		await user.pointer({ keys: "[MouseLeft]", target: document.documentElement });

		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
	});

	it("moves to the next item starting with a typed letter", async () => {
		const user = userEvent.setup();
		renderMenu();

		await user.click(trigger());
		await user.keyboard("{ArrowDown}");
		await waitFor(() => expect(item("Edit")).toHaveFocus());
		await user.keyboard("r");

		expect(item("Remove")).toHaveFocus();
		await user.keyboard("r");
		expect(item("Rename")).toHaveFocus();
	});

	it("still opens and still shows its tooltip when the trigger is also a tooltip trigger", async () => {
		const user = userEvent.setup();
		render(
			<TooltipProvider>
				<Tooltip delayDuration={50}>
					<DropdownMenu>
						<TooltipTrigger asChild>
							<DropdownMenuTrigger asChild>
								<button type="button">Actions</button>
							</DropdownMenuTrigger>
						</TooltipTrigger>
						<DropdownMenuContent>
							<DropdownMenuItem>Edit</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
					<TooltipContent>Open actions</TooltipContent>
				</Tooltip>
			</TooltipProvider>
		);

		await user.tab();
		expect(await screen.findByRole("tooltip")).toHaveTextContent("Open actions");
		await user.keyboard("{Enter}");

		expect(screen.getByRole("menu")).toBeInTheDocument();
	});
});
