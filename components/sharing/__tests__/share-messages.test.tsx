import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ShareMessages } from "../_case-sharing/share-messages";

describe("ShareMessages", () => {
	it("shows an error's text without an alert or status role", () => {
		render(<ShareMessages error="Failed to share case" notice={null} />);

		expect(screen.getByText("Failed to share case")).toBeVisible();
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(screen.queryByRole("status")).not.toBeInTheDocument();
	});

	it("shows a notice in a status region", () => {
		render(<ShareMessages error={null} notice="Vic already has access." />);

		expect(screen.getByRole("status")).toHaveTextContent(
			"Vic already has access."
		);
	});

	it("shows an error and a notice side by side, only the notice as status", () => {
		render(<ShareMessages error="Some error" notice="Some notice" />);

		expect(screen.getByText("Some error")).toBeInTheDocument();
		expect(screen.getByRole("status")).toHaveTextContent("Some notice");
	});

	it("shows nothing with neither", () => {
		const { container } = render(<ShareMessages error={null} notice={null} />);

		expect(container).toBeEmptyDOMElement();
	});
});
