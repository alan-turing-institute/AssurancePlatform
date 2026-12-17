import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./helpers/auth";
import { CASE_URL_PATTERN } from "./helpers/constants";
import {
	isMotion,
	type Motion,
	markPage,
	motionDuring,
	type PageMotion,
	recordMotion,
	settleMotion,
} from "./helpers/motion";
import { CaseEditorPage } from "./pages/case-editor-page";
import { DashboardPage } from "./pages/dashboard-page";

// Dialogs, sheets, popovers, selects, menus and tooltips fade, zoom and slide
// as they open and close. Someone who has asked their system for reduced
// motion gets the same overlays with none of that motion, and a closed
// overlay leaves the page at once. Everyone else still sees the motion, which
// is what shows the recorder is watching the right moments.

interface Overlay {
	/** Closes the overlay and waits until it has gone. */
	close: (page: Page) => Promise<void>;
	/** The overlay as the test titles name it. */
	name: string;
	/** Opens the overlay and waits until it is showing. */
	open: (page: Page) => Promise<void>;
	/** Brings up whatever the overlay sits in. */
	prepare?: (page: Page) => Promise<void>;
	/** The role of the overlay's own element, which animates or wraps the one that does. */
	role: string;
}

function shareDialog(page: Page) {
	return page.getByRole("dialog", { name: "Share Case", exact: true });
}

function permissionLevel(page: Page) {
	return page.getByRole("combobox", { name: "Permission Level", exact: true });
}

function settingsPopover(page: Page) {
	return page.getByRole("dialog").filter({
		has: page.getByRole("heading", { name: "Mode", exact: true }),
	});
}

function jsonSheet(page: Page) {
	return page.getByRole("dialog", { name: "JSON Editor", exact: true });
}

function helpTooltip(page: Page) {
	return page.getByRole("tooltip", { name: "Help", exact: true });
}

async function openShareDialog(page: Page) {
	await new CaseEditorPage(page).shareButton.click();
	await expect(shareDialog(page)).toBeVisible();
}

async function pressEscapeUntilHidden(page: Page, overlay: Locator) {
	await page.keyboard.press("Escape");
	await expect(overlay).toBeHidden();
}

const OVERLAYS: Overlay[] = [
	{
		name: "dialog",
		role: "dialog",
		open: openShareDialog,
		close: (page) => pressEscapeUntilHidden(page, shareDialog(page)),
	},
	{
		name: "select",
		role: "listbox",
		prepare: async (page) => {
			await openShareDialog(page);
			await expect(permissionLevel(page)).toBeVisible();
		},
		open: async (page) => {
			await permissionLevel(page).click();
			await expect(page.getByRole("listbox")).toBeVisible();
		},
		close: (page) => pressEscapeUntilHidden(page, page.getByRole("listbox")),
	},
	{
		name: "popover",
		role: "dialog",
		open: async (page) => {
			await new CaseEditorPage(page).settingsButton
				.getByRole("button", { name: "Settings", exact: true })
				.click();
			await expect(settingsPopover(page)).toBeVisible();
		},
		close: (page) => pressEscapeUntilHidden(page, settingsPopover(page)),
	},
	{
		name: "dropdown menu",
		role: "menu",
		open: async (page) => {
			await page
				.getByRole("button", { name: "More options", exact: true })
				.first()
				.click();
			await expect(page.getByRole("menu")).toBeVisible();
		},
		close: (page) => pressEscapeUntilHidden(page, page.getByRole("menu")),
	},
	{
		name: "sheet",
		role: "dialog",
		open: async (page) => {
			await new CaseEditorPage(page).jsonViewButton.click();
			await expect(jsonSheet(page)).toBeVisible();
		},
		// From the keyboard, so the pointer does not set off the Close
		// button's own hover fade.
		close: async (page) => {
			await jsonSheet(page)
				.getByRole("button", { name: "Close", exact: true })
				.press("Enter");
			await expect(jsonSheet(page)).toBeHidden();
		},
	},
	{
		name: "tooltip",
		role: "tooltip",
		// Focus shows a tooltip at once and blur hides it, with no pointer
		// passing over anything else on the way.
		open: async (page) => {
			await new CaseEditorPage(page).helpButton.focus();
			await expect(helpTooltip(page)).toBeVisible();
		},
		close: async (page) => {
			await new CaseEditorPage(page).helpButton.blur();
			await expect(helpTooltip(page)).toBeHidden();
		},
	},
];

async function openSimpleCase(page: Page) {
	await recordMotion(page);
	const dashboard = new DashboardPage(page);
	await dashboard.goto();
	await dashboard.caseCard("Simple Case").click();
	await page.waitForURL(CASE_URL_PATTERN);
	await expect(new CaseEditorPage(page).deleteButton).toBeVisible();
	await settleMotion(page);
}

/** Opens and closes the overlay, and returns what the page did in each half. */
async function openAndClose(page: Page, overlay: Overlay) {
	await openSimpleCase(page);
	if (overlay.prepare) {
		await overlay.prepare(page);
		await settleMotion(page);
	}
	await markPage(page);
	const opening = await motionDuring(page, () => overlay.open(page));
	const closing = await motionDuring(page, () => overlay.close(page));
	return { opening, closing };
}

/**
 * Motion of anything the overlay brought into the page: the overlay itself,
 * its backdrop, its contents and any overlay that opens as it closes. The
 * control that opened it is left out, and so is the case canvas fading a
 * card's text in, from a script, each time it draws the card again.
 */
function overlayMotion({ motion }: PageMotion): Motion[] {
	return motion.filter(
		(entry) =>
			isMotion(entry) &&
			!entry.onPageBefore &&
			!(entry.onCanvasCard && entry.kind === "script" && !entry.overlayRole)
	);
}

/** The overlay's own motion: on its element, or on one wrapping it. */
function ownMotion({ motion }: PageMotion, overlay: Overlay): Motion[] {
	return motion.filter(
		(entry) => isMotion(entry) && entry.overlayRole === overlay.role
	);
}

test.describe("Overlays when reduced motion is requested", () => {
	test.use({ reducedMotion: "reduce" });

	for (const overlay of OVERLAYS) {
		test(`a ${overlay.name} opens and closes with no animation and leaves at once`, async ({
			page,
		}) => {
			const { opening, closing } = await openAndClose(page, overlay);
			expect(overlayMotion(opening), "motion while opening").toEqual([]);
			expect(overlayMotion(closing), "motion while closing").toEqual([]);
			expect(closing.lingered, "left in the page after closing").toEqual([]);
		});
	}
});

test.describe("Overlays when no motion preference is set", () => {
	test.use({ reducedMotion: "no-preference" });

	for (const overlay of OVERLAYS) {
		test(`a ${overlay.name} animates as it opens and stays while it animates out`, async ({
			page,
		}) => {
			const { opening, closing } = await openAndClose(page, overlay);
			expect(ownMotion(opening, overlay), "opening").not.toEqual([]);
			expect(ownMotion(closing, overlay), "closing").not.toEqual([]);
			expect(closing.lingered, "left in the page after closing").not.toEqual(
				[]
			);
		});
	}
});
