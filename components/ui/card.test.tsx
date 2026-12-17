import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
	Card,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";

function renderCard() {
	return render(
		<Card data-testid="card" data-tour="case-card">
			<CardHeader data-testid="header">
				<CardTitle data-testid="title">My case</CardTitle>
				<CardDescription data-testid="description">
					About the case
				</CardDescription>
			</CardHeader>
			<CardContent data-testid="content">Body text</CardContent>
			<CardFooter data-testid="footer">Footer text</CardFooter>
		</Card>
	);
}

describe("Card", () => {
	it("makes the title a level 3 heading named by its text", () => {
		renderCard();

		expect(
			screen.getByRole("heading", { level: 3, name: "My case" })
		).toBeInTheDocument();
	});

	it("shows the description as a paragraph", () => {
		renderCard();

		expect(screen.getByText("About the case").tagName).toBe("P");
	});

	it("shows header, content and footer children in order without roles", () => {
		renderCard();

		const card = screen.getByTestId("card");
		const parts = ["header", "content", "footer"].map((id) =>
			screen.getByTestId(id)
		);
		for (const part of [card, ...parts]) {
			expect(part).not.toHaveAttribute("role");
		}
		expect(Array.from(card.children)).toEqual(parts);
		expect(
			within(screen.getByTestId("content")).getByText("Body text")
		).toBeInTheDocument();
		expect(
			within(screen.getByTestId("footer")).getByText("Footer text")
		).toBeInTheDocument();
	});

	it("passes attributes through to the card element", () => {
		renderCard();

		expect(screen.getByTestId("card")).toHaveAttribute(
			"data-tour",
			"case-card"
		);
	});

	it.each(["header", "title", "description", "content", "footer"])(
		"passes attributes through to the %s part",
		(id) => {
			renderCard();

			expect(screen.getByTestId(id)).toBeInTheDocument();
		}
	);
});
