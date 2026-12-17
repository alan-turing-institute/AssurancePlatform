import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { Badge } from "@/components/ui/badge";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "@/components/ui/tooltip";

describe("Badge", () => {
	it("shows its children as text, with no role, and is skipped by Tab", async () => {
		const user = userEvent.setup();
		render(
			<>
				<Badge data-testid="badge">Published</Badge>
				<button type="button">After</button>
			</>
		);

		const badge = screen.getByTestId("badge");
		expect(badge).toHaveTextContent("Published");
		expect(badge).not.toHaveAttribute("role");
		await user.tab();
		expect(screen.getByRole("button", { name: "After" })).toHaveFocus();
	});

	it("passes aria-label and data attributes to its element", () => {
		render(
			<Badge aria-label="Assertion status: Supported" data-derived-display="x">
				Supported
			</Badge>
		);

		const badge = screen.getByLabelText("Assertion status: Supported");
		expect(badge).toHaveAttribute("data-derived-display", "x");
	});

	it("opens a tooltip with the caller's explanation when pointed at", async () => {
		const user = userEvent.setup();
		render(
			<TooltipProvider delayDuration={0}>
				<Tooltip>
					<TooltipTrigger asChild>
						<Badge>Defeater</Badge>
					</TooltipTrigger>
					<TooltipContent>This element argues against a claim</TooltipContent>
				</Tooltip>
			</TooltipProvider>
		);

		await user.hover(screen.getByText("Defeater"));

		expect(
			await screen.findByRole("tooltip", {
				name: "This element argues against a claim",
			})
		).toBeInTheDocument();
	});
});
