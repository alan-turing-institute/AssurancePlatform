import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./helpers/auth";
import {
	type CaseShape,
	canvasBox,
	card,
	caseCanvas,
	chooseDirection,
	controlButton,
	deleteCase,
	drawnFitZoom,
	expectEveryCardInView,
	expectFitted,
	expectGoalViewLeftRight,
	expectGoalViewTopDown,
	expectViewNear,
	GOAL_ZOOM,
	generatedCaseFile,
	HALF_SIZE,
	type ImportedCase,
	importCase,
	openImportedCase,
	ROOT_GOAL_TEXT,
	readView,
	saveLayoutDirection,
	settle,
	zoomOutFully,
} from "./helpers/canvas-view";
import { openCase } from "./helpers/case-keyboard";

/**
 * How a case opens, and how far it can zoom out, when the whole diagram does
 * or does not fit the canvas at half size.
 */

/** Wide and deep, with a second goal card (a counter-goal) beneath it. */
const LARGE: CaseShape = {
	strategies: 4,
	claimsPerStrategy: 4,
	evidencePerClaim: 3,
	withCounterGoal: true,
};

/** Fits a desktop canvas at about 0.75; the window is resized to put it either side of half size. */
const MEDIUM: CaseShape = {
	strategies: 3,
	claimsPerStrategy: 2,
	evidencePerClaim: 0,
};

let imported: ImportedCase | null = null;

async function importShape(page: Page, name: string, shape: CaseShape) {
	imported = await importCase(page, generatedCaseFile(name, shape));
	return imported;
}

test.afterEach(async ({ page }) => {
	if (imported) {
		await deleteCase(page, imported.id);
		imported = null;
	}
});

/** Presses the canvas's fit button and expects the whole case in view below half size. */
async function expectFitButtonShowsWholeCase(canvas: Locator): Promise<void> {
	await controlButton(canvas, "fitview").click();
	await settle(canvas);
	expect((await expectFitted(canvas, 0)).zoom).toBeLessThan(HALF_SIZE);
	await expectEveryCardInView(canvas);
}

test.describe("a case too large to fit at half size", () => {
	test("opens on its goal at 0.75, centred across near the top", async ({
		page,
	}) => {
		const large = await importShape(page, "Large open view", LARGE);
		const canvas = await openImportedCase(page, large);

		expect(await drawnFitZoom(canvas)).toBeLessThan(HALF_SIZE);
		await expectGoalViewTopDown(canvas, card(canvas, ROOT_GOAL_TEXT));
	});

	test("saved as left-to-right, opens on its goal near the left edge, centred vertically", async ({
		page,
	}) => {
		const large = await importShape(page, "Large left-right view", LARGE);
		await saveLayoutDirection(page, large.id, "LR");
		const canvas = await openImportedCase(page, large);

		await expectGoalViewLeftRight(canvas, card(canvas, ROOT_GOAL_TEXT));
	});

	test("the fit button shows every element, below half size", async ({
		page,
	}) => {
		const large = await importShape(page, "Large fit button", LARGE);
		const canvas = await openImportedCase(page, large);

		await expectFitButtonShowsWholeCase(canvas);
	});

	test("after switching from left-to-right to top-down, the fit button still shows every element", async ({
		page,
	}) => {
		const large = await importShape(page, "Large direction then fit", LARGE);
		await saveLayoutDirection(page, large.id, "LR");
		const canvas = await openImportedCase(page, large);

		await chooseDirection(page, canvas, "Top-down");

		await expectFitButtonShowsWholeCase(canvas);
	});

	test("zooming out goes as far as the whole-case fit", async ({ page }) => {
		const large = await importShape(page, "Large zoom out", LARGE);
		const canvas = await openImportedCase(page, large);
		const whole = await drawnFitZoom(canvas);

		const furthest = await zoomOutFully(canvas);

		expect(furthest).toBeLessThan(HALF_SIZE);
		expect(furthest).toBeLessThanOrEqual(whole + 0.001);
	});
});

test.describe("a large case on a phone-width screen", () => {
	test.use({ viewport: { width: 390, height: 844 } });

	test("opens with its goal centred across and fully in view", async ({
		page,
	}) => {
		const large = await importShape(page, "Large phone view", LARGE);
		const canvas = await openImportedCase(page, large);

		await expectGoalViewTopDown(canvas, card(canvas, ROOT_GOAL_TEXT));
	});
});

/**
 * Sizes the window so the case's fit zoom on the canvas is about `target`,
 * then reopens the case, because the choice is made when the case opens.
 */
async function reopenWithFitZoom(
	page: Page,
	medium: ImportedCase,
	target: number
): Promise<Locator> {
	await page.setViewportSize({ width: 1600, height: 900 });
	const canvas = await openImportedCase(page, medium);
	const area = await canvasBox(canvas);
	// The medium case is limited by its width, so the fit zoom scales with the canvas width.
	const canvasWidth = (area.width * target) / (await drawnFitZoom(canvas));
	const width = Math.round(canvasWidth + 1600 - area.width);
	await page.setViewportSize({ width, height: 900 });
	return await openImportedCase(page, medium);
}

test.describe("a case either side of half size", () => {
	test("needing a little over half size, it opens fitted exactly as before", async ({
		page,
	}) => {
		const medium = await importShape(page, "Medium fits", MEDIUM);
		const canvas = await reopenWithFitZoom(page, medium, 0.6);

		const needed = await drawnFitZoom(canvas);
		expect(needed).toBeGreaterThan(HALF_SIZE);
		expect(needed).toBeLessThan(GOAL_ZOOM);
		await expectFitted(canvas, HALF_SIZE);
	});

	test("needing a little under half size, it opens on its goal", async ({
		page,
	}) => {
		const medium = await importShape(page, "Medium too large", MEDIUM);
		const canvas = await reopenWithFitZoom(page, medium, 0.42);

		expect(await drawnFitZoom(canvas)).toBeLessThan(HALF_SIZE);
		await expectGoalViewTopDown(canvas, card(canvas, ROOT_GOAL_TEXT));
	});
});

test.describe("a case that fits at half size", () => {
	test("opens fitted, and neither the fit button nor zooming out goes below half size", async ({
		page,
	}) => {
		await openCase(page, "Simple Case");
		const canvas = caseCanvas(page);
		await settle(canvas);
		expect(await drawnFitZoom(canvas)).toBeGreaterThanOrEqual(HALF_SIZE);

		const opened = await expectFitted(canvas, HALF_SIZE);
		await controlButton(canvas, "fitview").click();
		await settle(canvas);
		expectViewNear(await readView(canvas), opened);

		expect(await zoomOutFully(canvas)).toBeCloseTo(HALF_SIZE, 3);
	});
});
