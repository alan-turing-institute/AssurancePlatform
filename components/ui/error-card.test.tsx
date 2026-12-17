import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ErrorCard } from "@/components/ui/error-card";

describe("ErrorCard", () => {
	it("has default title and message", () => {
		render(<ErrorCard />);

		expect(
			screen.getByRole("heading", { level: 2, name: "Something went wrong" })
		).toBeInTheDocument();
		expect(
			screen.getByText("An unexpected error occurred. Please try again.")
		).toBeInTheDocument();
	});

	it("shows a given title as a level-2 heading and the given message", () => {
		render(<ErrorCard message="That case is gone." title="Case not found" />);

		expect(
			screen.getByRole("heading", { level: 2, name: "Case not found" })
		).toBeInTheDocument();
		expect(screen.getByText("That case is gone.")).toBeInTheDocument();
		expect(screen.queryByText("Something went wrong")).not.toBeInTheDocument();
	});

	it("offers Try again that calls onRetry once", async () => {
		const user = userEvent.setup();
		const onRetry = vi.fn();
		render(<ErrorCard onRetry={onRetry} />);

		await user.click(screen.getByRole("button", { name: "Try again" }));

		expect(onRetry).toHaveBeenCalledTimes(1);
	});

	it("offers no Try again button without onRetry", () => {
		render(<ErrorCard />);

		expect(
			screen.queryByRole("button", { name: "Try again" })
		).not.toBeInTheDocument();
	});

	it("links to the dashboard by default", () => {
		render(<ErrorCard />);

		expect(
			screen.getByRole("link", { name: "Go to dashboard" })
		).toHaveAttribute("href", "/dashboard");
	});

	it("leaves out the dashboard link when told to", () => {
		render(<ErrorCard showDashboardLink={false} />);

		expect(
			screen.queryByRole("link", { name: "Go to dashboard" })
		).not.toBeInTheDocument();
	});

	it("moves focus to the heading when focusTitle is set, without adding it to the Tab order", async () => {
		const user = userEvent.setup();
		render(<ErrorCard focusTitle onRetry={() => undefined} />);
		const heading = screen.getByRole("heading", { level: 2 });

		expect(heading).toHaveFocus();
		expect(heading).toHaveAttribute("tabindex", "-1");
		await user.tab();
		expect(screen.getByRole("button", { name: "Try again" })).toHaveFocus();
		await user.tab({ shift: true });
		expect(heading).not.toHaveFocus();
	});

	it("does not move focus and leaves the heading unfocusable by default", async () => {
		const user = userEvent.setup();
		render(<ErrorCard onRetry={() => undefined} />);
		const heading = screen.getByRole("heading", { level: 2 });

		expect(document.body).toHaveFocus();
		expect(heading).not.toHaveAttribute("tabindex");
		await user.click(heading);
		expect(heading).not.toHaveFocus();
	});

	it("moves focus to the heading when focusTitle is turned on after the card appeared", () => {
		const { rerender } = render(<ErrorCard />);
		const heading = screen.getByRole("heading", { level: 2 });
		expect(heading).not.toHaveFocus();

		rerender(<ErrorCard focusTitle />);

		expect(heading).toHaveFocus();
	});

	it("hides the warning icon from assistive technology", () => {
		const { container } = render(<ErrorCard />);

		expect(container.querySelector("svg")).toHaveAttribute(
			"aria-hidden",
			"true"
		);
	});
});
