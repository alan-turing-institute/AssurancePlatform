import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
	Accordion,
	AccordionContent,
	AccordionItem,
	AccordionTrigger,
} from "@/components/ui/accordion";

function renderAccordion() {
	return render(
		<Accordion collapsible type="single">
			<AccordionItem value="one">
				<AccordionTrigger>First topic</AccordionTrigger>
				<AccordionContent>First body</AccordionContent>
			</AccordionItem>
			<AccordionItem value="two">
				<AccordionTrigger>Second topic</AccordionTrigger>
				<AccordionContent>Second body</AccordionContent>
			</AccordionItem>
			<AccordionItem value="three">
				<AccordionTrigger>Third topic</AccordionTrigger>
				<AccordionContent>Third body</AccordionContent>
			</AccordionItem>
		</Accordion>
	);
}

const trigger = (name: string) => screen.getByRole("button", { name });

describe("Accordion", () => {
	it("shows each trigger as a button named by its text inside a level 3 heading", () => {
		renderAccordion();

		expect(screen.getAllByRole("heading", { level: 3 })).toHaveLength(3);
		expect(
			screen.getByRole("heading", { level: 3, name: "First topic" })
		).toContainElement(trigger("First topic"));
	});

	it("keeps sections closed with no content in the page at first", () => {
		renderAccordion();

		expect(trigger("First topic")).toHaveAttribute("aria-expanded", "false");
		expect(screen.queryByText("First body")).not.toBeInTheDocument();
	});

	it("opens a section on click and shows its content as a region named by the trigger", async () => {
		const user = userEvent.setup();
		renderAccordion();

		await user.click(trigger("First topic"));

		expect(trigger("First topic")).toHaveAttribute("aria-expanded", "true");
		expect(screen.getByRole("region", { name: "First topic" })).toHaveTextContent(
			"First body"
		);
	});

	it.each(["{Enter}", " "])("opens a section with %j on the focused trigger", async (key) => {
		const user = userEvent.setup();
		renderAccordion();

		trigger("Second topic").focus();
		await user.keyboard(key);

		expect(trigger("Second topic")).toHaveAttribute("aria-expanded", "true");
		expect(screen.getByText("Second body")).toBeVisible();
	});

	it("closes the open section when another is opened", async () => {
		const user = userEvent.setup();
		renderAccordion();

		await user.click(trigger("First topic"));
		await user.click(trigger("Second topic"));

		expect(trigger("First topic")).toHaveAttribute("aria-expanded", "false");
		expect(screen.queryByText("First body")).not.toBeInTheDocument();
		expect(trigger("Second topic")).toHaveAttribute("aria-expanded", "true");
		expect(screen.getByText("Second body")).toBeInTheDocument();
	});

	it("closes the open section when its trigger is pressed again, leaving all closed", async () => {
		const user = userEvent.setup();
		renderAccordion();

		await user.click(trigger("First topic"));
		await user.click(trigger("First topic"));

		for (const name of ["First topic", "Second topic", "Third topic"]) {
			expect(trigger(name)).toHaveAttribute("aria-expanded", "false");
		}
		expect(screen.queryByText("First body")).not.toBeInTheDocument();
	});

	it("moves focus between triggers with the arrow, Home and End keys", async () => {
		const user = userEvent.setup();
		renderAccordion();

		trigger("First topic").focus();
		await user.keyboard("{ArrowDown}");
		expect(trigger("Second topic")).toHaveFocus();
		await user.keyboard("{ArrowUp}");
		expect(trigger("First topic")).toHaveFocus();
		await user.keyboard("{End}");
		expect(trigger("Third topic")).toHaveFocus();
		await user.keyboard("{Home}");
		expect(trigger("First topic")).toHaveFocus();
	});
});
