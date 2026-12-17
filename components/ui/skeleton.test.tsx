import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Skeleton } from "@/components/ui/skeleton";

describe("Skeleton", () => {
	it("adds no text, role or accessible name for a screen reader", () => {
		const { container } = render(<Skeleton data-testid="skeleton" />);

		const skeleton = screen.getByTestId("skeleton");
		expect(container).toHaveTextContent("");
		expect(skeleton).not.toHaveAttribute("role");
		expect(skeleton).not.toHaveAccessibleName();
	});
});
