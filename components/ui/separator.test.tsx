import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Separator } from "@/components/ui/separator";

describe("Separator", () => {
	it("is hidden from screen readers by default", () => {
		render(<Separator data-testid="line" />);

		expect(screen.queryByRole("separator")).not.toBeInTheDocument();
		expect(screen.getByTestId("line")).toHaveAttribute("role", "none");
	});

	it("stays decorative with no orientation when vertical", () => {
		render(<Separator data-testid="line" orientation="vertical" />);

		const line = screen.getByTestId("line");
		expect(screen.queryByRole("separator")).not.toBeInTheDocument();
		expect(line).toHaveAttribute("role", "none");
		expect(line).not.toHaveAttribute("aria-orientation");
	});

	it("passes data attributes through to its element", () => {
		render(<Separator data-slot="divider" data-testid="line" />);

		expect(screen.getByTestId("line")).toHaveAttribute("data-slot", "divider");
	});
});
