import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/components/ui/collapsible";

type Props = Partial<React.ComponentProps<typeof Collapsible>>;

function renderCollapsible(props: Props = {}) {
	return render(
		<Collapsible {...props}>
			<CollapsibleTrigger>Details</CollapsibleTrigger>
			<CollapsibleContent>Hidden details text</CollapsibleContent>
		</Collapsible>
	);
}

const trigger = () => screen.getByRole("button", { name: "Details" });

describe("Collapsible", () => {
	it("starts closed with aria-expanded false and no content", () => {
		renderCollapsible();

		expect(trigger()).toHaveAttribute("aria-expanded", "false");
		expect(screen.queryByText("Hidden details text")).not.toBeInTheDocument();
	});

	it("starts open when defaultOpen is set", () => {
		renderCollapsible({ defaultOpen: true });

		expect(trigger()).toHaveAttribute("aria-expanded", "true");
		expect(screen.getByText("Hidden details text")).toBeInTheDocument();
	});

	it("toggles its content when uncontrolled", async () => {
		const user = userEvent.setup();
		renderCollapsible();

		await user.click(trigger());
		expect(screen.getByText("Hidden details text")).toBeInTheDocument();
		expect(trigger()).toHaveAttribute("aria-expanded", "true");

		await user.click(trigger());
		expect(screen.queryByText("Hidden details text")).not.toBeInTheDocument();
	});

	it.each(["{Enter}", " "])("toggles with %j on the focused trigger", async (key) => {
		const user = userEvent.setup();
		renderCollapsible();

		await user.tab();
		await user.keyboard(key);

		expect(screen.getByText("Hidden details text")).toBeInTheDocument();
	});

	it("asks for the opposite state and waits for the caller when controlled", async () => {
		const user = userEvent.setup();
		const onOpenChange = vi.fn();
		renderCollapsible({ open: false, onOpenChange });

		await user.click(trigger());

		expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(true);
		expect(screen.queryByText("Hidden details text")).not.toBeInTheDocument();
	});

	it("asks to close when controlled open", async () => {
		const user = userEvent.setup();
		const onOpenChange = vi.fn();
		renderCollapsible({ open: true, onOpenChange });

		await user.click(trigger());

		expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
		expect(screen.getByText("Hidden details text")).toBeInTheDocument();
	});
});
