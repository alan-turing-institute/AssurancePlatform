import { readFile } from "node:fs/promises";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./helpers/auth";
import {
	type CaseShape,
	canvasBox,
	card,
	cardBoxes,
	chooseDirection,
	controlButton,
	deleteCase,
	evidenceText,
	expectFitted,
	expectGoalViewLeftRight,
	expectGoalViewTopDown,
	expectWholeCaseAtFitZoom,
	GOAL_ZOOM,
	generatedCaseFile,
	HALF_SIZE,
	type ImportedCase,
	importCase,
	openImportedCase,
	parkPointer,
	ROOT_GOAL_TEXT,
	readView,
	settle,
	unionOf,
	zoomOutFully,
} from "./helpers/canvas-view";

/**
 * After each re-layout that fits the view, a case too large to fit at half
 * size returns to its goal, and one that fits is fitted. Search centring,
 * image export and the documentation's read-only canvas keep their own views.
 */

const LARGE: CaseShape = {
	strategies: 4,
	claimsPerStrategy: 4,
	evidencePerClaim: 3,
};

/** An exported SVG's own width and height, and each card drawn in it. */
const SVG_SIZE = /<svg[^>]*\swidth="([\d.]+)"[^>]*\sheight="([\d.]+)"/;
const SVG_CARD = /class="react-flow__node /g;

let imported: ImportedCase | null = null;

async function openLargeCase(page: Page, name: string) {
	imported = await importCase(page, generatedCaseFile(name, LARGE));
	const canvas = await openImportedCase(page, imported);
	return { canvas, goal: card(canvas, ROOT_GOAL_TEXT) };
}

test.afterEach(async ({ page }) => {
	if (imported) {
		await deleteCase(page, imported.id);
		imported = null;
	}
});

async function clickAndSettle(page: Page, canvas: Locator, target: Locator) {
	await target.click();
	await parkPointer(page, canvas);
	await settle(canvas);
}

test.describe("a large case returns to its goal after a re-layout", () => {
	test("the toolbar's Focus button, after the fit button has zoomed out", async ({
		page,
	}) => {
		const { canvas, goal } = await openLargeCase(page, "Relayout focus");
		await clickAndSettle(page, canvas, controlButton(canvas, "fitview"));
		expect((await readView(canvas)).zoom).not.toBeCloseTo(GOAL_ZOOM, 2);

		await clickAndSettle(page, canvas, page.getByTestId("toolbar-focus"));

		await expectGoalViewTopDown(canvas, goal);
	});

	test("changing the layout direction in Settings, each way", async ({
		page,
	}) => {
		const { canvas, goal } = await openLargeCase(page, "Relayout direction");

		await chooseDirection(page, canvas, "Left-right");
		await expectGoalViewLeftRight(canvas, goal);

		await chooseDirection(page, canvas, "Top-down");
		await expectGoalViewTopDown(canvas, goal);
	});

	test("hiding the goal's descendants fits what is left, with the half-size limit back; showing them returns to the goal", async ({
		page,
	}) => {
		const { canvas, goal } = await openLargeCase(page, "Relayout toggle");
		const toggle = goal.getByRole("button", { name: "Show/Hide children" });

		await clickAndSettle(page, canvas, toggle);
		await expect(canvas.locator(".react-flow__node")).toHaveCount(1);
		await expectWholeCaseAtFitZoom(canvas, HALF_SIZE);
		expect(await zoomOutFully(canvas)).toBeCloseTo(HALF_SIZE, 3);

		await clickAndSettle(page, canvas, toggle);
		await expect(canvas.locator(".react-flow__node")).toHaveCount(
			imported?.elementCount ?? 0
		);
		// Cards shown again keep a placeholder width until they are next
		// measured, so the goal sits a few pixels off the horizontal centre
		// here. It still has the goal zoom, lies fully inside the canvas and
		// stays near the top.
		await expectGoalViewTopDown(canvas, goal, 30);
	});

	test("expanding and then collapsing the goal card, after zooming in", async ({
		page,
	}) => {
		const { canvas, goal } = await openLargeCase(page, "Relayout expand");
		await clickAndSettle(page, canvas, controlButton(canvas, "zoomin"));
		expect((await readView(canvas)).zoom).not.toBeCloseTo(GOAL_ZOOM, 2);

		await clickAndSettle(
			page,
			canvas,
			goal.getByRole("button", { name: "Expand node" })
		);
		await expectGoalViewTopDown(canvas, goal);

		await clickAndSettle(page, canvas, controlButton(canvas, "zoomin"));
		await clickAndSettle(
			page,
			canvas,
			goal.getByRole("button", { name: "Collapse node" })
		);
		await expectGoalViewTopDown(canvas, goal);
	});
});

test.describe("views a large case keeps unchanged", () => {
	test("header search centres the matched element at the largest zoom", async ({
		page,
	}) => {
		const { canvas } = await openLargeCase(page, "Search centring");
		const target = evidenceText(4, 4, 3);

		await page.getByRole("button", { name: "Search", exact: true }).click();
		await page.locator("#searchValue").fill(target);
		await page
			.getByRole("dialog")
			.getByRole("button", { name: target })
			.click();
		await expect(page.getByRole("dialog")).toHaveCount(0);
		await parkPointer(page, canvas);
		await settle(canvas);

		const view = await readView(canvas);
		expect(view.zoom).toBeCloseTo(2, 3);
		const area = await canvasBox(canvas);
		const box = await card(canvas, target).boundingBox();
		expect(box).not.toBeNull();
		const centreX = (box?.x ?? 0) + (box?.width ?? 0) / 2 - area.x;
		const centreY = (box?.y ?? 0) + (box?.height ?? 0) / 2 - area.y;
		expect(Math.abs(centreX - area.width / 2)).toBeLessThanOrEqual(2);
		expect(Math.abs(centreY - area.height / 2)).toBeLessThanOrEqual(2);
	});

	test("an SVG image export covers the whole diagram", async ({ page }) => {
		const { canvas } = await openLargeCase(page, "Image export");
		const bounds = unionOf(await cardBoxes(canvas));

		await page.getByTestId("toolbar-export").click();
		await page.getByLabel("SVG", { exact: true }).click();
		const download = page.waitForEvent("download");
		await page.getByRole("button", { name: "Download SVG" }).click();
		const svg = await readFile(await (await download).path(), "utf8");

		const size = SVG_SIZE.exec(svg);
		expect(Number(size?.[1])).toBeCloseTo(bounds.width + 200, 0);
		expect(Number(size?.[2])).toBeCloseTo(bounds.height + 200, 0);
		const drawn = svg.match(SVG_CARD) ?? [];
		expect(drawn).toHaveLength(imported?.elementCount ?? -1);
	});
});

test("the documentation's read-only canvas fits its case on open and after a card expands", async ({
	page,
}) => {
	await page.goto("/docs/curriculum/tea-trainee/01-first-sip/exploration");
	const canvas = page.locator("#progressive-viewer .react-flow");
	await expect(canvas.locator(".react-flow__node").first()).toBeVisible();
	await settle(canvas);
	await expectFitted(canvas, HALF_SIZE);

	// A later stage draws several cards, so expanding the last one grows the diagram.
	const nextStage = page.getByRole("button", {
		name: "Continue to next stage",
	});
	await nextStage.click();
	await nextStage.click();
	await expect
		.poll(() => canvas.locator(".react-flow__node").count())
		.toBeGreaterThan(1);
	await settle(canvas);
	await expectFitted(canvas, HALF_SIZE);
	const before = unionOf(await cardBoxes(canvas));

	await clickAndSettle(
		page,
		canvas,
		canvas.getByRole("button", { name: "Expand node" }).last()
	);
	expect(unionOf(await cardBoxes(canvas)).height).toBeGreaterThan(
		before.height
	);
	await expectFitted(canvas, HALF_SIZE);
});
