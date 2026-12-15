import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuShortcut,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

function PartsMenu() {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<button type="button">Options</button>
			</DropdownMenuTrigger>
			<DropdownMenuContent>
				<DropdownMenuLabel>View settings</DropdownMenuLabel>
				<DropdownMenuCheckboxItem checked>Show grid</DropdownMenuCheckboxItem>
				<DropdownMenuCheckboxItem checked={false}>
					Show rulers
				</DropdownMenuCheckboxItem>
				<DropdownMenuRadioGroup value="small">
					<DropdownMenuRadioItem value="small">Small</DropdownMenuRadioItem>
					<DropdownMenuRadioItem value="large">Large</DropdownMenuRadioItem>
				</DropdownMenuRadioGroup>
				<DropdownMenuItem>
					Save <DropdownMenuShortcut>Ctrl S</DropdownMenuShortcut>
				</DropdownMenuItem>
				<DropdownMenuSub>
					<DropdownMenuSubTrigger>More tools</DropdownMenuSubTrigger>
					<DropdownMenuSubContent>
						<DropdownMenuItem>Export</DropdownMenuItem>
					</DropdownMenuSubContent>
				</DropdownMenuSub>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

async function openMenu() {
	const user = userEvent.setup();
	render(<PartsMenu />);
	await user.click(screen.getByRole("button", { name: "Options" }));
	return user;
}

describe("DropdownMenu parts", () => {
	it("shows a label as text inside the open menu", async () => {
		await openMenu();

		expect(screen.getByText("View settings")).toBeVisible();
	});

	it("exposes checkbox items with their checked state", async () => {
		await openMenu();

		expect(
			screen.getByRole("menuitemcheckbox", { name: "Show grid" })
		).toBeChecked();
		expect(
			screen.getByRole("menuitemcheckbox", { name: "Show rulers" })
		).not.toBeChecked();
	});

	it("exposes radio items with the selected one checked", async () => {
		await openMenu();

		expect(screen.getByRole("menuitemradio", { name: "Small" })).toBeChecked();
		expect(
			screen.getByRole("menuitemradio", { name: "Large" })
		).not.toBeChecked();
	});

	it("shows the shortcut hint within its item", async () => {
		await openMenu();

		expect(screen.getByRole("menuitem", { name: /Save/ })).toHaveTextContent(
			"Ctrl S"
		);
	});

	it("opens a submenu from its trigger and lists the submenu's items", async () => {
		const user = await openMenu();

		const subTrigger = screen.getByRole("menuitem", { name: "More tools" });
		expect(subTrigger).toHaveAttribute("aria-haspopup", "menu");
		expect(screen.queryByRole("menuitem", { name: "Export" })).toBeNull();
		await user.click(subTrigger);

		expect(screen.getByRole("menuitem", { name: "Export" })).toBeVisible();
	});
});
