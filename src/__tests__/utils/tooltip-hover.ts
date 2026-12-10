import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";

/** Longer than any tooltip's open delay in the app (Radix's default is 700 ms). */
const PAST_OPEN_DELAY_MS = 2000;

/** How long a lookup waits for a tooltip to open, leaving room for a loaded machine. */
const TOOLTIP_WAIT_MS = 3000;

/**
 * Finds the open tooltip after a real-time hover. A tooltip opens only after
 * its delay, and the default one-second wait leaves little room above that.
 */
export function findTooltip(): Promise<HTMLElement> {
	return screen.findByRole("tooltip", {}, { timeout: TOOLTIP_WAIT_MS });
}

/**
 * Hovers an element, then moves the clock well past every tooltip's open
 * delay, so a check that no tooltip opened cannot pass only because it ran
 * before the delay was up. The clock is faked only for the hover itself, so
 * the wait costs no real time.
 *
 * `shouldAdvanceTime` keeps the fake clock moving with real time as well:
 * Testing Library ends each user-event action by waiting on a zero-delay
 * timer that it advances only under Jest's fake timers, and under Vitest's
 * that timer would otherwise never fire.
 */
export async function hoverPastTooltipDelay(element: Element): Promise<void> {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	try {
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		await user.hover(element);
		await act(async () => {
			await vi.advanceTimersByTimeAsync(PAST_OPEN_DELAY_MS);
		});
	} finally {
		vi.useRealTimers();
	}
}
