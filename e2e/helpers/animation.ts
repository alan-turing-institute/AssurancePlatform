import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Resolves once every finite animation and transition running on the element,
 * or on anything inside it, has finished. A dialog or popover fades and zooms
 * as it opens; its colours, and the keys it answers, are only settled after
 * that. An animation that is cancelled counts as finished; an endless one
 * (a spinner, a pulse, the edge dash) is skipped, as it never finishes.
 */
export async function waitForAnimationsToFinish(
	locator: Locator
): Promise<void> {
	await locator.evaluate((element) =>
		Promise.all(
			element
				.getAnimations({ subtree: true })
				.filter(
					(animation) =>
						animation.effect?.getComputedTiming().endTime !==
						Number.POSITIVE_INFINITY
				)
				.map((animation) => animation.finished.catch(() => undefined))
		)
	);
}

/**
 * Waits until no tooltip is mounted. A tooltip that has just closed stays
 * mounted, and stays the topmost layer for Escape, until its exit animation
 * ends, so an Escape sent in that window is spent on the tooltip.
 */
export async function expectNoTooltips(page: Page): Promise<void> {
	await expect(page.locator("[role='tooltip']")).toHaveCount(0);
}
