import type { Locator, Page } from "@playwright/test";
import { expectNoTooltips } from "./helpers/animation";
import { expect, test } from "./helpers/auth";
import { goalNode, openCase } from "./helpers/case-keyboard";

// An overlay a canvas node opens is a React child of the node, so a key
// pressed in it travels up to the canvas library's node key handler, which
// selects the node on Escape. While the overlay fades out it is still
// mounted, so Escape must not leave the node selected.

const EDIT_DIALOG_NAME = /Editing G1/;
const HIGHLIGHTED_EDGE = ".case-edge__path--highlighted";

function propertyNode(page: Page): Locator {
	return page.locator(".react-flow__node", { hasText: "P1" });
}

async function expectNothingSelected(page: Page) {
	await expect(page.locator(".react-flow__node.selected")).toHaveCount(0);
	await expect(page.locator(HIGHLIGHTED_EDGE)).toHaveCount(0);
}

async function escapeClosesWithoutSelecting(page: Page, overlay: Locator) {
	await expect(overlay).toBeVisible();
	await expectNothingSelected(page);
	await expectNoTooltips(page);
	await page.keyboard.press("Escape");
	await expect(overlay).toBeHidden();
	await expectNothingSelected(page);
}

test.describe("Escape in an overlay opened from a canvas node", () => {
	test("the element edit dialog closes and the node stays unselected", async ({
		page,
	}) => {
		await openCase(page, "Simple Case");
		await goalNode(page)
			.getByRole("button", { name: "Edit element", exact: true })
			.click();
		await escapeClosesWithoutSelecting(
			page,
			page.getByRole("dialog", { name: EDIT_DIALOG_NAME })
		);
	});

	test("the options menu closes and the node stays unselected", async ({
		page,
	}) => {
		await openCase(page, "Simple Case");
		await propertyNode(page)
			.getByRole("button", { name: "More options", exact: true })
			.click();
		await escapeClosesWithoutSelecting(
			page,
			page
				.getByRole("menu")
				.filter({ has: page.getByRole("menuitem", { name: "Delete" }) })
		);
	});

	test("the add-child popover closes and the node stays unselected", async ({
		page,
	}) => {
		await openCase(page, "Simple Case");
		await goalNode(page)
			.getByRole("button", { name: "Add child element", exact: true })
			.click();
		await escapeClosesWithoutSelecting(
			page,
			page.getByRole("dialog").filter({ hasText: "Add Element" })
		);
	});
});
