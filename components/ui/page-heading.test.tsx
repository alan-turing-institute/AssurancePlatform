import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import PageHeading from "@/components/ui/page-heading";

describe("PageHeading", () => {
	it("shows the title as a level-2 heading", () => {
		render(<PageHeading title="Trash" />);

		expect(
			screen.getByRole("heading", { level: 2, name: "Trash" })
		).toBeInTheDocument();
	});

	it("shows the description under the heading", () => {
		render(<PageHeading description="Deleted cases live here." title="Trash" />);

		expect(screen.getByText("Deleted cases live here.")).toBeVisible();
	});

	it("renders no description paragraph when none is given", () => {
		const { container } = render(<PageHeading title="Trash" />);

		expect(container.querySelector("p")).toBeNull();
	});

	it("renders no description paragraph for an empty description", () => {
		const { container } = render(<PageHeading description="" title="Trash" />);

		expect(container.querySelector("p")).toBeNull();
	});
});
