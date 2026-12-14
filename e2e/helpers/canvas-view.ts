import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";

/**
 * Reads and predicts the case canvas's view (pan and zoom) for the tests of
 * how a case opens and refits. Every prediction here is worked out from what
 * the page draws, independently of the application's own view code.
 */

interface Box {
	height: number;
	width: number;
	x: number;
	y: number;
}

interface View {
	x: number;
	y: number;
	zoom: number;
}

/** The canvas library's default zoom limits and fit padding. */
export const HALF_SIZE = 0.5;
const MAX_ZOOM = 2;
const FIT_PADDING = 0.1;
/** The zoom a large case's goal is shown at. */
export const GOAL_ZOOM = 0.75;
/** How long nothing on the canvas may move before its view counts as settled. */
const QUIET_MS = 1500;
const PIXEL_TOLERANCE = 2;

export const ROOT_GOAL_TEXT = "Root goal of the generated case";
const COUNTER_GOAL_TEXT = "Counter-goal raised against the first claim";

type ElementType = "GOAL" | "STRATEGY" | "PROPERTY_CLAIM" | "EVIDENCE";

interface TreeElement {
	children: TreeElement[];
	defeatsElementId?: string;
	description: string;
	id: string;
	inSandbox: boolean;
	isDefeater?: boolean;
	name: string;
	role?: "TOP_LEVEL";
	type: ElementType;
}

export interface CaseShape {
	claimsPerStrategy: number;
	evidencePerClaim: number;
	strategies: number;
	/** Adds a counter-goal (another goal card) beneath the first claim. */
	withCounterGoal?: boolean;
}

function element(
	type: ElementType,
	name: string,
	description: string,
	children: TreeElement[] = []
): TreeElement {
	return {
		id: randomUUID(),
		type,
		name,
		description,
		inSandbox: false,
		children,
	};
}

export function evidenceText(s: number, c: number, e: number): string {
	return `Evidence item ${s}-${c}-${e} for the generated case`;
}

function times<T>(count: number, make: (index: number) => T): T[] {
	return Array.from({ length: count }, (_, index) => make(index + 1));
}

function claim(s: number, c: number, shape: CaseShape): TreeElement {
	const evidence = times(shape.evidencePerClaim, (e) =>
		element("EVIDENCE", `E${s}.${c}.${e}`, evidenceText(s, c, e))
	);
	const node = element(
		"PROPERTY_CLAIM",
		`P${s}.${c}`,
		`Claim ${s}-${c} holds`,
		evidence
	);
	if (shape.withCounterGoal && s === 1 && c === 1) {
		const counter = element("GOAL", "CG1", COUNTER_GOAL_TEXT);
		counter.isDefeater = true;
		counter.defeatsElementId = node.id;
		node.children.push(counter);
	}
	return node;
}

/** A nested (version 1.0) case file: one goal, its strategies, claims and evidence. */
export function generatedCaseFile(name: string, shape: CaseShape) {
	const strategies = times(shape.strategies, (s) =>
		element(
			"STRATEGY",
			`S${s}`,
			`Strategy ${s} for the generated case`,
			times(shape.claimsPerStrategy, (c) => claim(s, c, shape))
		)
	);
	const root = element("GOAL", "G1", ROOT_GOAL_TEXT, strategies);
	root.role = "TOP_LEVEL";
	return {
		version: "1.0",
		exportedAt: new Date().toISOString(),
		case: { name, description: "Generated for the canvas view tests" },
		tree: root,
	};
}

export interface ImportedCase {
	elementCount: number;
	id: string;
}

/** Imports a case file as the signed-in user and returns its id. */
export async function importCase(
	page: Page,
	file: object
): Promise<ImportedCase> {
	const response = await page.request.post("/api/cases/import", {
		data: file,
	});
	expect(response.status(), await response.text()).toBe(200);
	const body = (await response.json()) as {
		elementCount?: unknown;
		id?: unknown;
	};
	expect(typeof body.id).toBe("string");
	expect(body.id).not.toBe("");
	expect(typeof body.elementCount).toBe("number");
	return { id: body.id as string, elementCount: body.elementCount as number };
}

/** Moves the one imported case to the trash and then deletes it for good. */
export async function deleteCase(page: Page, id: string): Promise<void> {
	if (typeof id !== "string" || id.length === 0) {
		throw new Error("refusing to delete a case without an id");
	}
	await page.request.delete(`/api/cases/${id}`);
	await page.request.delete(`/api/cases/${id}/purge`);
}

export async function saveLayoutDirection(
	page: Page,
	id: string,
	direction: "TB" | "LR"
): Promise<void> {
	const response = await page.request.put(`/api/cases/${id}`, {
		data: { layoutDirection: direction },
	});
	expect(response.status(), await response.text()).toBe(200);
}

export function caseCanvas(page: Page): Locator {
	return page.locator("#ReactFlow");
}

/** The card whose text includes `text`. */
export function card(canvas: Locator, text: string): Locator {
	return canvas.locator(".react-flow__node").filter({ hasText: text });
}

/** Opens a case page and waits until every card is drawn and the view has settled. */
export async function openImportedCase(
	page: Page,
	imported: ImportedCase
): Promise<Locator> {
	await page.goto(`/case/${imported.id}`);
	const canvas = caseCanvas(page);
	await expect(canvas.locator(".react-flow__node")).toHaveCount(
		imported.elementCount,
		{ timeout: 20_000 }
	);
	await settle(canvas);
	return canvas;
}

/**
 * True once neither the view nor any card has moved or changed size for
 * `quietMs`. The function runs in the page, so it carries everything it needs.
 */
function quietFor(root: Element, quietMs: number): boolean {
	const probe = window as unknown as { __viewProbe?: [string, number] };
	const parts = [root.querySelector(".react-flow__viewport")];
	parts.push(...root.querySelectorAll(".react-flow__node"));
	const signature = parts
		.map((el) => {
			const box = el as HTMLElement | null;
			return `${box?.getAttribute("style")} ${box?.offsetWidth}x${box?.offsetHeight}`;
		})
		.join("|");
	const now = performance.now();
	if (probe.__viewProbe?.[0] !== signature) {
		probe.__viewProbe = [signature, now];
		return false;
	}
	return now - probe.__viewProbe[1] >= quietMs;
}

/**
 * Waits until the canvas stops moving. A layout runs a moment after a case
 * opens and after each change that re-lays it out, and it asks for a fit
 * again, so a view read before then can be overwritten.
 */
export async function settle(canvas: Locator): Promise<void> {
	await canvas.evaluate(() => {
		(window as unknown as { __viewProbe?: unknown }).__viewProbe = undefined;
	});
	await expect
		.poll(() => canvas.evaluate(quietFor, QUIET_MS), {
			intervals: [100],
			timeout: 20_000,
		})
		.toBe(true);
}

const VIEW_TRANSFORM =
	/translate\((-?[\d.e+-]+)px,\s*(-?[\d.e+-]+)px\)\s*scale\((-?[\d.e+-]+)\)/;

function parseView(transform: string): View {
	const match = VIEW_TRANSFORM.exec(transform);
	if (!match) {
		throw new Error(`unexpected viewport transform "${transform}"`);
	}
	return { x: Number(match[1]), y: Number(match[2]), zoom: Number(match[3]) };
}

export async function readView(canvas: Locator): Promise<View> {
	const transform = await canvas
		.locator(".react-flow__viewport")
		.evaluate((el) => (el as HTMLElement).style.transform);
	return parseView(transform);
}

/** The canvas's size and place on the page. */
export async function canvasBox(canvas: Locator): Promise<Box> {
	const box = await canvas.boundingBox();
	if (!box) {
		throw new Error("the canvas is not on the page");
	}
	return box;
}

/** Every drawn card's box in diagram coordinates (before pan and zoom). */
export function cardBoxes(canvas: Locator): Promise<Box[]> {
	return canvas.locator(".react-flow__node").evaluateAll((els) =>
		els.map((el) => {
			const node = el as HTMLElement;
			const [x, y] = node.style.transform.match(/-?[\d.]+/g) ?? [];
			return {
				x: Number(x),
				y: Number(y),
				width: node.offsetWidth,
				height: node.offsetHeight,
			};
		})
	);
}

export function unionOf(boxes: Box[]): Box {
	const left = Math.min(...boxes.map((b) => b.x));
	const top = Math.min(...boxes.map((b) => b.y));
	const right = Math.max(...boxes.map((b) => b.x + b.width));
	const bottom = Math.max(...boxes.map((b) => b.y + b.height));
	return { x: left, y: top, width: right - left, height: bottom - top };
}

/** The zoom at which `bounds` fills the canvas with the library's fit padding. */
function fitZoom(bounds: Box, canvas: Box): number {
	return Math.min(
		canvas.width / (bounds.width * (1 + FIT_PADDING)),
		canvas.height / (bounds.height * (1 + FIT_PADDING))
	);
}

/** The zoom at which every drawn card fits the canvas, with no zoom limit. */
export async function drawnFitZoom(canvas: Locator): Promise<number> {
	return fitZoom(unionOf(await cardBoxes(canvas)), await canvasBox(canvas));
}

/** The view the canvas library's fit gives for `bounds` with zoom limited to `minZoom`. */
function fittedView(bounds: Box, canvas: Box, minZoom: number): View {
	const zoom = Math.min(Math.max(fitZoom(bounds, canvas), minZoom), MAX_ZOOM);
	return {
		x: canvas.width / 2 - (bounds.x + bounds.width / 2) * zoom,
		y: canvas.height / 2 - (bounds.y + bounds.height / 2) * zoom,
		zoom,
	};
}

export function expectViewNear(actual: View, expected: View): void {
	expect(actual.zoom).toBeCloseTo(expected.zoom, 3);
	expect(Math.abs(actual.x - expected.x)).toBeLessThanOrEqual(PIXEL_TOLERANCE);
	expect(Math.abs(actual.y - expected.y)).toBeLessThanOrEqual(PIXEL_TOLERANCE);
}

/** Expects the view to be the library's fit of every drawn card, limited to `minZoom`. */
export async function expectFitted(
	canvas: Locator,
	minZoom: number
): Promise<View> {
	const bounds = unionOf(await cardBoxes(canvas));
	const expected = fittedView(bounds, await canvasBox(canvas), minZoom);
	expectViewNear(await readView(canvas), expected);
	return expected;
}

/**
 * Expects the fit's zoom, limited to `minZoom`, with every card in view, but
 * not the exact centring. After a card's descendants are hidden, the canvas
 * keeps a placeholder size for the cards still on screen, so a fit there has
 * always been centred a little off; this checks the choice of view alone.
 */
export async function expectWholeCaseAtFitZoom(
	canvas: Locator,
	minZoom: number
): Promise<void> {
	const bounds = unionOf(await cardBoxes(canvas));
	const expected = fittedView(bounds, await canvasBox(canvas), minZoom);
	expect((await readView(canvas)).zoom).toBeCloseTo(expected.zoom, 3);
	await expectEveryCardInView(canvas);
}

/** Expects every drawn card to lie inside the canvas in the current view. */
export async function expectEveryCardInView(canvas: Locator): Promise<void> {
	const view = await readView(canvas);
	const area = await canvasBox(canvas);
	const outside = (await cardBoxes(canvas)).filter(
		(b) =>
			view.x + b.x * view.zoom < -1 ||
			view.y + b.y * view.zoom < -1 ||
			view.x + (b.x + b.width) * view.zoom > area.width + 1 ||
			view.y + (b.y + b.height) * view.zoom > area.height + 1
	);
	expect(outside).toEqual([]);
}

/** Whether the card is the topmost thing at its top, middle and bottom. */
function unobstructed(el: Element): boolean {
	const r = el.getBoundingClientRect();
	const middle = r.x + r.width / 2;
	return [r.y + 4, r.y + r.height / 2, r.y + r.height - 4].every((y) =>
		el.contains(document.elementFromPoint(middle, y))
	);
}

/** Where the goal card sits inside the canvas, in screen pixels. */
async function goalPlacement(canvas: Locator, goal: Locator) {
	const area = await canvasBox(canvas);
	const box = await goal.boundingBox();
	if (!box) {
		throw new Error("the goal card is not on the page");
	}
	return {
		area,
		left: box.x - area.x,
		top: box.y - area.y,
		right: box.x + box.width - area.x,
		bottom: box.y + box.height - area.y,
		centreX: box.x + box.width / 2 - area.x,
		centreY: box.y + box.height / 2 - area.y,
	};
}

async function expectGoalShown(canvas: Locator, goal: Locator) {
	expect((await readView(canvas)).zoom).toBeCloseTo(GOAL_ZOOM, 3);
	const place = await goalPlacement(canvas, goal);
	expect(place.left).toBeGreaterThanOrEqual(0);
	expect(place.top).toBeGreaterThanOrEqual(0);
	expect(place.right).toBeLessThanOrEqual(place.area.width);
	expect(place.bottom).toBeLessThanOrEqual(place.area.height);
	expect(await goal.evaluate(unobstructed)).toBe(true);
	return place;
}

/** Top-to-bottom: the goal at 0.75, near the top and centred across. */
export async function expectGoalViewTopDown(
	canvas: Locator,
	goal: Locator,
	centreTolerance = PIXEL_TOLERANCE
): Promise<void> {
	const place = await expectGoalShown(canvas, goal);
	expect(Math.abs(place.centreX - place.area.width / 2)).toBeLessThanOrEqual(
		centreTolerance
	);
	expect(place.top).toBeLessThanOrEqual(place.area.height / 4);
}

/** Left-to-right: the goal at 0.75, near the left edge and centred vertically. */
export async function expectGoalViewLeftRight(
	canvas: Locator,
	goal: Locator
): Promise<void> {
	const place = await expectGoalShown(canvas, goal);
	expect(Math.abs(place.centreY - place.area.height / 2)).toBeLessThanOrEqual(
		PIXEL_TOLERANCE
	);
	expect(place.left).toBeLessThanOrEqual(place.area.width / 4);
}

export function controlButton(
	canvas: Locator,
	name: "fitview" | "zoomin" | "zoomout"
): Locator {
	return canvas.locator(`.react-flow__controls-${name}`);
}

/** Presses the zoom-out control until the canvas will not zoom out further. */
export async function zoomOutFully(canvas: Locator): Promise<number> {
	const zoomOut = controlButton(canvas, "zoomout");
	for (let press = 0; press < 60; press++) {
		if (await zoomOut.isDisabled()) {
			break;
		}
		const before = (await readView(canvas)).zoom;
		await zoomOut.click();
		await expect
			.poll(async () => (await readView(canvas)).zoom)
			.not.toBe(before);
	}
	await settle(canvas);
	return (await readView(canvas)).zoom;
}

/** Moves the pointer off every card and control, so no tooltip covers the canvas. */
export async function parkPointer(page: Page, canvas: Locator): Promise<void> {
	const area = await canvasBox(canvas);
	await page.mouse.move(area.x + area.width - 4, area.y + area.height / 2);
}

/** Picks a layout direction in the case's Settings, closes them and waits for the canvas. */
export async function chooseDirection(
	page: Page,
	canvas: Locator,
	label: "Left-right" | "Top-down"
): Promise<void> {
	await page.getByTestId("toolbar-settings").click();
	await page.getByRole("button", { name: label }).click();
	await page.keyboard.press("Escape");
	await parkPointer(page, canvas);
	await settle(canvas);
}
