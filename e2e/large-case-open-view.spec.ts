import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import prisma from "@/lib/prisma";
import type { CaseExportV2, ElementV2 } from "@/lib/schemas/case-export";
import { expect, test } from "./helpers/auth";
import { settle } from "./helpers/canvas-view";
import { openCase } from "./helpers/case-keyboard";

test.use({ viewport: { width: 1280, height: 720 } });

function element(
	elementType: ElementV2["elementType"],
	name: string,
	parentId: string | null
): ElementV2 {
	return {
		id: randomUUID(),
		elementType,
		name,
		description: `Description of ${name}`,
		role: elementType === "GOAL" ? "TOP_LEVEL" : "SUPPORTING",
		parentId,
		inSandbox: false,
	};
}

function largeCase(): CaseExportV2 {
	const goal = element("GOAL", "G1", null);
	const strategy = element("STRATEGY", "S1", goal.id);
	const elements = [goal, strategy];
	const evidenceLinks: CaseExportV2["evidenceLinks"] = [];
	for (let i = 1; i <= 40; i++) {
		const claim = element("PROPERTY_CLAIM", `P${i}`, strategy.id);
		const evidence = element("EVIDENCE", `E${i}`, null);
		elements.push(claim, evidence);
		evidenceLinks.push({ claimId: claim.id, evidenceId: evidence.id });
	}
	return {
		version: "2.0",
		exportedAt: new Date().toISOString(),
		case: { name: `Large case ${randomUUID()}`, description: "A wide tree" },
		elements,
		evidenceLinks,
	};
}

function zoom(page: Page) {
	return page
		.locator("#ReactFlow .react-flow__viewport")
		.evaluate((viewport) => {
			return new DOMMatrixReadOnly(getComputedStyle(viewport).transform).a;
		});
}

async function expectCardsInside(
	page: Page,
	count: number,
	selector = ".react-flow__node"
) {
	const canvas = page.locator("#ReactFlow");
	await expect(canvas.locator(selector)).toHaveCount(count);
	await expect
		.poll(() =>
			canvas.evaluate((flow, query) => {
				const bounds = flow.getBoundingClientRect();
				return Array.from(flow.querySelectorAll(query)).filter((node) => {
					const rect = node.getBoundingClientRect();
					return (
						rect.width > 0 &&
						rect.height > 0 &&
						getComputedStyle(node).visibility === "visible" &&
						rect.left >= bounds.left &&
						rect.right <= bounds.right &&
						rect.top >= bounds.top &&
						rect.bottom <= bounds.bottom
					);
				}).length;
			}, selector)
		)
		.toBe(count);
}

test("a large case opens on the goal and Fit view shows the entire tree", async ({
	page,
}) => {
	const data = largeCase();
	const response = await page.request.post("/api/cases/import", { data });
	expect(response.ok()).toBe(true);
	const { id } = await response.json();
	if (typeof id !== "string" || !id.trim()) {
		throw new Error("Import returned no case id");
	}
	try {
		await page.goto(`/case/${id}`);
		await expect.poll(() => zoom(page)).toBe(0.75);
		await expectCardsInside(page, 1, ".react-flow__node-goal");
		const canvas = page.locator("#ReactFlow");
		await settle(canvas);
		await canvas.getByRole("button", { name: "fit view", exact: true }).click();
		await expect.poll(() => zoom(page)).toBeLessThan(0.5);
		await expectCardsInside(page, data.elements.length);
	} finally {
		await prisma.assuranceCase.deleteMany({ where: { id } });
	}
});

test("Simple Case opens with all five cards in view at zoom 0.5 or higher", async ({
	page,
}) => {
	await openCase(page, "Simple Case");
	await expectCardsInside(page, 5);
	await expect.poll(() => zoom(page)).toBeGreaterThanOrEqual(0.5);
});
