import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { Button } from "@/components/ui/button";
import {
	ButtonGroup,
	ButtonGroupSeparator,
	ButtonGroupText,
} from "@/components/ui/button-group";

describe("ButtonGroup", () => {
	it("is a group, named by aria-label, that contains its buttons", () => {
		render(
			<ButtonGroup aria-label="Branches">
				<Button>Previous</Button>
				<Button>Next</Button>
			</ButtonGroup>
		);

		const group = screen.getByRole("group", { name: "Branches" });
		expect(within(group).getAllByRole("button")).toHaveLength(2);
	});

	it("shows a separator that is vertical unless told otherwise", () => {
		render(
			<ButtonGroup>
				<Button>Previous</Button>
				<ButtonGroupSeparator decorative={false} />
				<Button>Next</Button>
			</ButtonGroup>
		);

		expect(screen.getByRole("separator")).toHaveAttribute(
			"aria-orientation",
			"vertical"
		);
	});

	it("shows ButtonGroupText as plain text that Tab skips", async () => {
		const user = userEvent.setup();
		render(
			<ButtonGroup>
				<Button>Previous</Button>
				<ButtonGroupText>2 of 3</ButtonGroupText>
				<Button>Next</Button>
			</ButtonGroup>
		);

		expect(screen.getByText("2 of 3")).toBeVisible();
		await user.tab();
		await user.tab();
		expect(screen.getByRole("button", { name: "Next" })).toHaveFocus();
	});
});
