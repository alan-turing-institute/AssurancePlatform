import { render, screen } from "@testing-library/react";
import { Inbox } from "lucide-react";
import { describe, expect, it } from "vitest";
import { EmptyState } from "@/components/ui/empty-state";

describe("EmptyState", () => {
	it("shows the title as a level-3 heading", () => {
		render(<EmptyState message="Nothing here yet." title="No patterns" />);

		expect(
			screen.getByRole("heading", { level: 3, name: "No patterns" })
		).toBeInTheDocument();
	});

	it("shows the message text", () => {
		render(<EmptyState message="Nothing here yet." title="No patterns" />);

		expect(screen.getByText("Nothing here yet.")).toBeVisible();
	});

	it("hides the icon from assistive technology", () => {
		const { container } = render(
			<EmptyState icon={Inbox} message="Nothing here." title="Empty" />
		);

		expect(container.querySelector("svg")).toHaveAttribute(
			"aria-hidden",
			"true"
		);
		expect(screen.queryByRole("img")).not.toBeInTheDocument();
	});

	it("renders without an icon", () => {
		const { container } = render(
			<EmptyState message="Nothing here." title="Empty" />
		);

		expect(container.querySelector("svg")).toBeNull();
	});

	it("shows any children beneath the message", () => {
		render(
			<EmptyState message="Nothing here." title="Empty">
				<button type="button">Create one</button>
			</EmptyState>
		);

		expect(
			screen.getByRole("button", { name: "Create one" })
		).toBeInTheDocument();
	});
});
