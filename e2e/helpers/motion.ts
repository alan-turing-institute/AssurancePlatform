import { expect, type Page } from "@playwright/test";

/**
 * One animation the page ran: a CSS animation, a CSS transition, or one a
 * script started with the Web Animations API.
 */
export interface Motion {
	/** The animated element's tag, role, state and classes, for messages. */
	element: string;
	/** True for an animation that repeats for ever, such as a loading spinner. */
	endless: boolean;
	kind: "animation" | "script" | "transition";
	/** The keyframes' name, or the property a transition changes. */
	name: string;
	/** True when the element is part of a card on the case canvas. */
	onCanvasCard: boolean;
	/** True when the element was in the page when it was last marked. */
	onPageBefore: boolean;
	/**
	 * The overlay role (dialog, menu, listbox, tooltip) of the animated
	 * element, or of the element it wraps, so motion can be traced to the
	 * overlay that made it.
	 */
	overlayRole: string | null;
}

/** What the page did from just before an action until it settled. */
export interface PageMotion {
	/**
	 * Overlay elements still in the page three frames after they began to
	 * close: an overlay that closes at once is gone within one.
	 */
	lingered: string[];
	/** Every animation the page started. */
	motion: Motion[];
}

interface MotionRecorder {
	lingered: string[];
	markPage: () => void;
	pending: () => number;
	record: () => void;
	seen: Motion[];
}

declare global {
	interface Window {
		teaMotion?: MotionRecorder;
	}
}

// A transition of colour or shadow (hover, focus rings) is feedback, not
// motion; one of these properties moves or fades an element.
const MOVING_PROPERTIES = new Set([
	"opacity",
	"rotate",
	"scale",
	"transform",
	"translate",
]);

/**
 * Runs in the page before any of its scripts. It looks at every animation
 * the document has on every frame, and again whenever an animation or a
 * transition starts, and keeps one entry per animation it has seen. Because
 * it watches the whole time, an animation is seen however briefly it runs.
 *
 * It also watches for an overlay element being marked as closing (Radix's
 * `data-state="closed"`, Base UI's `data-closed` or `data-ending-style`) and
 * notes any that are still in the page three frames later. Elements that
 * were in the page when it was last marked, and elements inside an overlay,
 * are not overlays of their own and are left out.
 */
function installMotionRecorder(): void {
	const overlaySelector = [
		"alertdialog",
		"dialog",
		"listbox",
		"menu",
		"tooltip",
	]
		.map((role) => `[role="${role}"]`)
		.join(",");
	const lingerFrames = 3;
	const known = new WeakSet<Animation>();
	const seen: Motion[] = [];
	const lingered: string[] = [];
	const closing = new Map<Element, number>();
	let pageBefore = new WeakSet<Element>();
	let frame = 0;

	function kindOf(animation: Animation): Motion["kind"] {
		if (animation instanceof CSSAnimation) {
			return "animation";
		}
		return animation instanceof CSSTransition ? "transition" : "script";
	}

	function nameOf(animation: Animation): string {
		if (animation instanceof CSSAnimation) {
			return animation.animationName;
		}
		return animation instanceof CSSTransition
			? animation.transitionProperty
			: animation.id;
	}

	function overlayRoleOf(element: Element): string | null {
		const overlay = element.matches(overlaySelector)
			? element
			: element.querySelector(overlaySelector);
		return overlay?.getAttribute("role") ?? null;
	}

	function describeElement(element: Element): string {
		const role = element.getAttribute("role") ?? "";
		const state = element.getAttribute("data-state") ?? "";
		const classes = Array.from(element.classList).slice(0, 8).join(".");
		return `<${element.localName} role="${role}" data-state="${state}"> .${classes}`;
	}

	function describe(animation: Animation, element: Element): Motion {
		return {
			kind: kindOf(animation),
			name: nameOf(animation),
			endless:
				animation.effect?.getTiming().iterations === Number.POSITIVE_INFINITY,
			overlayRole: overlayRoleOf(element),
			onCanvasCard: element.closest(".react-flow__node") !== null,
			onPageBefore: pageBefore.has(element),
			element: describeElement(element),
		};
	}

	function record(): void {
		for (const animation of document.getAnimations()) {
			const effect = animation.effect;
			if (known.has(animation) || !(effect instanceof KeyframeEffect)) {
				continue;
			}
			known.add(animation);
			if (effect.target) {
				seen.push(describe(animation, effect.target));
			}
		}
	}

	function isClosed(element: Element): boolean {
		return (
			element.getAttribute("data-state") === "closed" ||
			element.hasAttribute("data-closed") ||
			element.hasAttribute("data-ending-style")
		);
	}

	function isOverlayLayer(element: Element): boolean {
		return !(
			pageBefore.has(element) || element.parentElement?.closest(overlaySelector)
		);
	}

	function noteClosing(records: MutationRecord[]): void {
		for (const { target } of records) {
			const element = target as Element;
			if (!closing.has(element) && isClosed(element)) {
				closing.set(element, frame);
			}
		}
	}

	function checkClosing(): void {
		for (const [element, since] of closing) {
			if (!(element.isConnected && isClosed(element))) {
				closing.delete(element);
			} else if (frame - since >= lingerFrames) {
				closing.delete(element);
				lingered.push(describeElement(element));
			}
		}
	}

	function everyFrame(): void {
		frame += 1;
		record();
		checkClosing();
		requestAnimationFrame(everyFrame);
	}

	window.teaMotion = {
		seen,
		lingered,
		record,
		markPage: () => {
			pageBefore = new WeakSet(document.querySelectorAll("*"));
		},
		pending: () => closing.size,
	};
	window.addEventListener("animationstart", record, true);
	window.addEventListener("transitionrun", record, true);
	new MutationObserver((records) =>
		noteClosing(
			records.filter((entry) => isOverlayLayer(entry.target as Element))
		)
	).observe(document, {
		attributes: true,
		subtree: true,
		attributeFilter: ["data-state", "data-closed", "data-ending-style"],
	});
	requestAnimationFrame(everyFrame);
}

/** Records every animation the page runs. Call before the page is loaded. */
export async function recordMotion(page: Page): Promise<void> {
	await page.addInitScript(installMotionRecorder);
}

function recorded(): { lingered: number; seen: number } {
	if (!window.teaMotion) {
		throw new Error("the motion recorder is not installed in this page");
	}
	window.teaMotion.record();
	return {
		lingered: window.teaMotion.lingered.length,
		seen: window.teaMotion.seen.length,
	};
}

function recordedSince(from: { lingered: number; seen: number }): PageMotion {
	if (!window.teaMotion) {
		throw new Error("the motion recorder is not installed in this page");
	}
	return {
		lingered: window.teaMotion.lingered.slice(from.lingered),
		motion: window.teaMotion.seen.slice(from.seen),
	};
}

/** Notes every element now in the page, as the page an overlay opens over. */
export async function markPage(page: Page): Promise<void> {
	await page.evaluate(() => {
		if (!window.teaMotion) {
			throw new Error("the motion recorder is not installed in this page");
		}
		window.teaMotion.markPage();
	});
}

function unsettled(): number {
	const running = document
		.getAnimations()
		.filter(
			(animation) =>
				animation.playState === "running" &&
				animation.effect?.getTiming().iterations !== Number.POSITIVE_INFINITY
		);
	return running.length + (window.teaMotion?.pending() ?? 0);
}

/**
 * Waits two frames, so any animation the last change set off has started,
 * then until every animation that ends has ended and every closing overlay
 * has either gone or been noted as lingering.
 */
export async function settleMotion(page: Page): Promise<void> {
	await page.evaluate(
		() =>
			new Promise<void>((resolve) => {
				requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
			})
	);
	await expect.poll(() => page.evaluate(unsettled)).toBe(0);
}

/**
 * Runs an action, waits for the page to settle, and returns what the page
 * did from just before the action until then.
 */
export async function motionDuring(
	page: Page,
	action: () => Promise<void>
): Promise<PageMotion> {
	const before = await page.evaluate(recorded);
	await action();
	await settleMotion(page);
	return page.evaluate(recordedSince, before);
}

/**
 * Motion a person sees as movement or fading: any animation that ends, and
 * any transition of opacity or of an element's position, size or rotation.
 * Endless animations (spinners, loading placeholders, a blinking caret) and
 * colour or shadow transitions are left out.
 */
export function isMotion(motion: Motion): boolean {
	if (motion.endless) {
		return false;
	}
	return motion.kind !== "transition" || MOVING_PROPERTIES.has(motion.name);
}
