import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import {
	Command,
	CommandDialog,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
	CommandSeparator,
	CommandShortcut,
} from "@/components/ui/command";
import { DialogTitle } from "@/components/ui/dialog";

interface HarnessProps {
	commandProps?: Partial<React.ComponentProps<typeof Command>>;
	inputProps?: Partial<React.ComponentProps<typeof CommandInput>>;
	listProps?: Partial<React.ComponentProps<typeof CommandList>>;
	onSelect?: (value: string) => void;
}

function Harness({ commandProps, inputProps, listProps, onSelect }: HarnessProps) {
	return (
		<Command {...commandProps}>
			<CommandInput placeholder="Search cases" {...inputProps} />
			<CommandList {...listProps}>
				<CommandEmpty>Nothing found</CommandEmpty>
				<CommandGroup>
					<CommandItem keywords={["alpha"]} onSelect={() => onSelect?.("alpha")}>
						Alpha case
					</CommandItem>
					<CommandItem keywords={["beta"]} onSelect={() => onSelect?.("beta")}>
						Beta case
					</CommandItem>
					<CommandItem keywords={["gamma"]} onSelect={() => onSelect?.("gamma")}>
						Gamma case
					</CommandItem>
				</CommandGroup>
			</CommandList>
		</Command>
	);
}

const input = () => screen.getByRole("combobox");
const option = (name: string) => screen.getByRole("option", { name });

describe("Command", () => {
	it("shows a combobox with its placeholder that controls a listbox of named options", () => {
		render(<Harness />);

		expect(input()).toHaveAttribute("placeholder", "Search cases");
		expect(screen.getByRole("listbox")).toBeInTheDocument();
		expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
			"Alpha case",
			"Beta case",
			"Gamma case",
		]);
	});

	it("highlights the first option", () => {
		render(<Harness />);

		expect(option("Alpha case")).toHaveAttribute("aria-selected", "true");
		expect(option("Beta case")).toHaveAttribute("aria-selected", "false");
	});

	it("moves the highlight with ArrowDown and ArrowUp", async () => {
		const user = userEvent.setup();
		render(<Harness />);

		await user.type(input(), "{ArrowDown}");
		expect(option("Beta case")).toHaveAttribute("aria-selected", "true");
		expect(input()).toHaveAttribute("aria-activedescendant", option("Beta case").id);
		await user.keyboard("{ArrowDown}");
		expect(option("Gamma case")).toHaveAttribute("aria-selected", "true");
		await user.keyboard("{ArrowUp}");
		expect(option("Beta case")).toHaveAttribute("aria-selected", "true");
	});

	it("selects the highlighted option with Enter", async () => {
		const user = userEvent.setup();
		const onSelect = vi.fn();
		render(<Harness onSelect={onSelect} />);

		await user.type(input(), "{ArrowDown}{Enter}");

		expect(onSelect).toHaveBeenCalledExactlyOnceWith("beta");
	});

	it("selects an option when it is clicked", async () => {
		const user = userEvent.setup();
		const onSelect = vi.fn();
		render(<Harness onSelect={onSelect} />);

		await user.click(option("Gamma case"));

		expect(onSelect).toHaveBeenCalledExactlyOnceWith("gamma");
	});

	it("removes options that do not match the typed text", async () => {
		const user = userEvent.setup();
		render(<Harness />);

		await user.type(input(), "beta");

		expect(screen.getAllByRole("option")).toHaveLength(1);
		expect(option("Beta case")).toBeInTheDocument();
		expect(option("Beta case")).toHaveAttribute("aria-selected", "true");
	});

	it("lets a custom filter decide which options show", async () => {
		const user = userEvent.setup();
		const filter = (_value: string, search: string, keywords?: string[]) =>
			keywords?.[0]?.toLowerCase() === search.toLowerCase() ? 1 : 0;
		render(<Harness commandProps={{ filter }} />);

		await user.type(input(), "GAMMA");

		expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
			"Gamma case",
		]);
	});

	it("shows the empty message only when nothing matches", async () => {
		const user = userEvent.setup();
		render(<Harness />);
		expect(screen.queryByText("Nothing found")).not.toBeInTheDocument();

		await user.type(input(), "zzz");

		expect(screen.getByText("Nothing found")).toBeInTheDocument();
		expect(screen.queryAllByRole("option")).toHaveLength(0);
	});

	it("keeps a forceMount option visible whatever is typed", async () => {
		const user = userEvent.setup();
		render(
			<Command>
				<CommandInput placeholder="Model" />
				<CommandList>
					<CommandItem>Real model</CommandItem>
					<CommandItem forceMount>Use typed name</CommandItem>
				</CommandList>
			</Command>
		);

		await user.type(input(), "zzz");

		expect(option("Use typed name")).toBeInTheDocument();
		expect(screen.queryByRole("option", { name: "Real model" })).not.toBeInTheDocument();
	});

	it("reports typed text through onValueChange", async () => {
		const user = userEvent.setup();
		const onValueChange = vi.fn();
		render(<Harness inputProps={{ onValueChange }} />);

		await user.type(input(), "ab");

		expect(onValueChange).toHaveBeenNthCalledWith(1, "a");
		expect(onValueChange).toHaveBeenLastCalledWith("ab");
	});

	it("shows a controlled value in the input", () => {
		function Controlled() {
			const [value] = useState("gam");
			return <Harness inputProps={{ onValueChange: vi.fn(), value }} />;
		}
		render(<Controlled />);

		expect(input()).toHaveValue("gam");
		expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
			"Gamma case",
		]);
	});

	it("shows a separator and a shortcut hint between and beside the options", () => {
		render(
			<Command>
				<CommandList>
					<CommandItem>
						Open <CommandShortcut>Ctrl K</CommandShortcut>
					</CommandItem>
					<CommandSeparator />
					<CommandItem>Close</CommandItem>
				</CommandList>
			</Command>
		);

		expect(screen.getByRole("separator")).toBeInTheDocument();
		expect(screen.getByRole("option", { name: /Open/ })).toHaveTextContent(
			"Ctrl K"
		);
	});

	it("offers the same search box and options inside a dialog", async () => {
		const user = userEvent.setup();
		const onSelect = vi.fn();
		render(
			<CommandDialog open>
				<DialogTitle>Jump to</DialogTitle>
				<CommandInput placeholder="Search cases" />
				<CommandList>
					<CommandItem onSelect={onSelect}>Alpha case</CommandItem>
				</CommandList>
			</CommandDialog>
		);

		const dialog = screen.getByRole("dialog", { name: "Jump to" });
		expect(within(dialog).getByRole("combobox")).toBeInTheDocument();
		await user.click(within(dialog).getByRole("option", { name: "Alpha case" }));

		expect(onSelect).toHaveBeenCalledTimes(1);
	});

	it("passes aria-busy to the listbox", () => {
		render(<Harness listProps={{ "aria-busy": true }} />);

		expect(screen.getByRole("listbox")).toHaveAttribute("aria-busy", "true");
	});
});
