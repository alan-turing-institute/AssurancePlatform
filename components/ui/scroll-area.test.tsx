import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { ScrollArea } from "@/components/ui/scroll-area";

describe("ScrollArea", () => {
	it("puts every child in the page in source order", () => {
		render(
			<ScrollArea>
				<h2>Heading</h2>
				<ul>
					<li>First entry</li>
					<li>Second entry</li>
				</ul>
				<button type="button">Act</button>
			</ScrollArea>
		);

		expect(screen.getByRole("heading", { name: "Heading" })).toBeInTheDocument();
		expect(screen.getAllByRole("listitem").map((n) => n.textContent)).toEqual([
			"First entry",
			"Second entry",
		]);
		expect(screen.getByRole("button", { name: "Act" })).toBeInTheDocument();
		expect(
			screen
				.getByRole("heading")
				.compareDocumentPosition(screen.getByRole("button"))
		).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
	});

	it("reaches focusable children with Tab in their normal order", async () => {
		const user = userEvent.setup();
		render(
			<ScrollArea>
				<button type="button">One</button>
				<a href="#two">Two</a>
				<input aria-label="Three" />
			</ScrollArea>
		);

		await user.tab();
		expect(screen.getByRole("button", { name: "One" })).toHaveFocus();
		await user.tab();
		expect(screen.getByRole("link", { name: "Two" })).toHaveFocus();
		await user.tab();
		expect(screen.getByRole("textbox", { name: "Three" })).toHaveFocus();
	});
});
