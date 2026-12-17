import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

type Props = Partial<React.ComponentProps<typeof Tabs>>;

function renderTabs(props: Props = {}, forceMountSecond = false) {
	return render(
		<Tabs defaultValue="one" {...props}>
			<TabsList>
				<TabsTrigger value="one">Overview</TabsTrigger>
				<TabsTrigger value="two">Settings</TabsTrigger>
				<TabsTrigger value="three">History</TabsTrigger>
			</TabsList>
			<TabsContent value="one">Overview body</TabsContent>
			<TabsContent forceMount={forceMountSecond || undefined} value="two">
				<input aria-label="Draft" />
			</TabsContent>
			<TabsContent value="three">History body</TabsContent>
		</Tabs>
	);
}

const tab = (name: string) => screen.getByRole("tab", { name });

describe("Tabs", () => {
	it("exposes a tablist of tabs with only the current one selected", () => {
		renderTabs();

		expect(screen.getByRole("tablist")).toBeInTheDocument();
		expect(screen.getAllByRole("tab")).toHaveLength(3);
		expect(tab("Overview")).toHaveAttribute("aria-selected", "true");
		expect(tab("Settings")).toHaveAttribute("aria-selected", "false");
		expect(tab("History")).toHaveAttribute("aria-selected", "false");
	});

	it("shows the current panel named by its tab", () => {
		renderTabs();

		expect(screen.getByRole("tabpanel", { name: "Overview" })).toHaveTextContent(
			"Overview body"
		);
	});

	it("shows a different first tab when defaultValue says so", () => {
		renderTabs({ defaultValue: "three" });

		expect(tab("History")).toHaveAttribute("aria-selected", "true");
		expect(screen.getByRole("tabpanel", { name: "History" })).toBeInTheDocument();
	});

	it("lets a controlled value decide the tab", async () => {
		const user = userEvent.setup();
		renderTabs({ defaultValue: undefined, value: "two", onValueChange: vi.fn() });

		expect(tab("Settings")).toHaveAttribute("aria-selected", "true");
		await user.click(tab("History"));
		expect(tab("Settings")).toHaveAttribute("aria-selected", "true");
	});

	it("selects a tab on click, shows its panel and reports its value", async () => {
		const user = userEvent.setup();
		const onValueChange = vi.fn();
		renderTabs({ onValueChange });

		await user.click(tab("History"));

		expect(onValueChange).toHaveBeenCalledExactlyOnceWith("three");
		expect(tab("History")).toHaveAttribute("aria-selected", "true");
		expect(screen.getByRole("tabpanel", { name: "History" })).toBeInTheDocument();
		expect(screen.queryByText("Overview body")).not.toBeInTheDocument();
	});

	it("moves focus and selection with the arrow keys, wrapping at the ends", async () => {
		const user = userEvent.setup();
		renderTabs();

		tab("Overview").focus();
		await user.keyboard("{ArrowRight}");
		expect(tab("Settings")).toHaveFocus();
		expect(tab("Settings")).toHaveAttribute("aria-selected", "true");
		await user.keyboard("{ArrowLeft}{ArrowLeft}");
		expect(tab("History")).toHaveFocus();
		expect(tab("History")).toHaveAttribute("aria-selected", "true");
		await user.keyboard("{ArrowRight}");
		expect(tab("Overview")).toHaveFocus();
	});

	it("jumps to the last and first tab with End and Home", async () => {
		const user = userEvent.setup();
		renderTabs();

		tab("Overview").focus();
		await user.keyboard("{End}");
		expect(tab("History")).toHaveFocus();
		expect(tab("History")).toHaveAttribute("aria-selected", "true");
		await user.keyboard("{Home}");
		expect(tab("Overview")).toHaveFocus();
		expect(tab("Overview")).toHaveAttribute("aria-selected", "true");
	});

	it("puts only the selected tab in the Tab order, then moves to its panel", async () => {
		const user = userEvent.setup();
		renderTabs();

		await user.tab();
		expect(tab("Overview")).toHaveFocus();
		expect(tab("Settings")).toHaveAttribute("tabindex", "-1");
		await user.tab();
		expect(screen.getByRole("tabpanel", { name: "Overview" })).toHaveFocus();
	});

	it("removes an unselected panel without forceMount", () => {
		renderTabs();

		expect(screen.queryByLabelText("Draft")).not.toBeInTheDocument();
		expect(screen.queryByText("History body")).not.toBeInTheDocument();
	});

	it("keeps a forceMount panel and what was typed in it while another tab shows", async () => {
		const user = userEvent.setup();
		renderTabs({ defaultValue: "two" }, true);

		await user.type(screen.getByLabelText("Draft"), "kept text");
		await user.click(tab("Overview"));

		expect(screen.getByLabelText("Draft", { selector: "input" })).toHaveValue(
			"kept text"
		);
		await user.click(tab("Settings"));
		expect(screen.getByLabelText("Draft")).toHaveValue("kept text");
	});
});
