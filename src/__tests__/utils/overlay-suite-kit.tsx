import { render, screen, waitFor } from "@testing-library/react";
import userEvent, {
	PointerEventsCheckLevel,
} from "@testing-library/user-event";
import { type ComponentType, type RefObject, useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";

export interface OverlayProps {
	children: React.ReactNode;
	isOpen: boolean;
	onDismiss: () => void;
	returnFocusRef: RefObject<HTMLElement | null>;
}

type OpenerState = "stays" | "leaves" | "turns-inert";

interface HostProps {
	fallback?: "usable" | "inert";
	Overlay: ComponentType<OverlayProps>;
	onDismiss?: () => void;
	opener?: OpenerState;
	startOpen?: boolean;
}

const TITLE = "Overlay title";

function Host({
	Overlay,
	onDismiss,
	startOpen = false,
	opener = "stays",
	fallback = "usable",
}: HostProps) {
	const [open, setOpen] = useState(startOpen);
	const [after, setAfter] = useState<OpenerState>("stays");
	const fallbackRef = useRef<HTMLButtonElement>(null);
	const dismiss = () => {
		onDismiss?.();
		setAfter(opener);
		setOpen(false);
	};
	return (
		<>
			{after === "leaves" ? null : (
				<button
					disabled={after === "turns-inert"}
					onClick={() => setOpen(true)}
					type="button"
				>
					Opener
				</button>
			)}
			<button disabled={fallback === "inert"} ref={fallbackRef} type="button">
				Fallback
			</button>
			<Overlay isOpen={open} onDismiss={dismiss} returnFocusRef={fallbackRef}>
				<label>
					Name
					<input />
				</label>
				<button type="button">Inner action</button>
			</Overlay>
		</>
	);
}

const overlay = () => screen.getByRole("dialog", { name: TITLE });

const noPointerCheck = () =>
	userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never });

function renderOpen(Overlay: ComponentType<OverlayProps>, onDismiss = vi.fn()) {
	render(<Host Overlay={Overlay} onDismiss={onDismiss} startOpen />);
	return onDismiss;
}

function openFromOpener(
	Overlay: ComponentType<OverlayProps>,
	extra: Partial<HostProps> = {}
) {
	const user = noPointerCheck();
	render(<Host Overlay={Overlay} {...extra} />);
	return user;
}

async function openAndClose(user: ReturnType<typeof noPointerCheck>) {
	await user.click(screen.getByRole("button", { name: "Opener" }));
	await screen.findByRole("dialog");
	await user.keyboard("{Escape}");
	await waitFor(() =>
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
	);
}

function registerDismissals(Overlay: ComponentType<OverlayProps>) {
	it("has a Close button that dismisses once", async () => {
		const user = noPointerCheck();
		const onDismiss = renderOpen(Overlay);

		await user.click(screen.getByRole("button", { name: "Close" }));

		expect(onDismiss).toHaveBeenCalledTimes(1);
	});

	it("dismisses once on Escape", async () => {
		const user = noPointerCheck();
		const onDismiss = renderOpen(Overlay);

		await user.keyboard("{Escape}");

		expect(onDismiss).toHaveBeenCalledTimes(1);
	});

	it("dismisses on a pointer press outside, not on one inside", async () => {
		const user = noPointerCheck();
		const onDismiss = renderOpen(Overlay);

		await user.click(screen.getByRole("button", { name: "Inner action" }));
		expect(onDismiss).not.toHaveBeenCalled();
		await user.click(document.body);

		expect(onDismiss).toHaveBeenCalledTimes(1);
	});

	it("never reports a dismissal when the caller changes isOpen", () => {
		const onDismiss = vi.fn();
		const props = { onDismiss, returnFocusRef: { current: null } };
		const view = render(
			<Overlay {...props} isOpen>
				x
			</Overlay>
		);
		view.rerender(
			<Overlay {...props} isOpen={false}>
				x
			</Overlay>
		);
		view.rerender(
			<Overlay {...props} isOpen>
				x
			</Overlay>
		);

		expect(onDismiss).not.toHaveBeenCalled();
	});
}

function registerFocus(Overlay: ComponentType<OverlayProps>) {
	it("moves focus inside when it opens", () => {
		renderOpen(Overlay);

		expect(overlay()).toContainElement(document.activeElement as HTMLElement);
	});

	it("keeps Tab and Shift+Tab inside while open", async () => {
		const user = noPointerCheck();
		renderOpen(Overlay);

		for (const shift of [false, false, false, false, true, true, true]) {
			await user.tab({ shift });
			expect(overlay()).toContainElement(document.activeElement as HTMLElement);
		}
	});

	it("hides the content outside from assistive technology while open", () => {
		renderOpen(Overlay);

		expect(
			screen.queryByRole("button", { name: "Fallback" })
		).not.toBeInTheDocument();
	});
}

function registerReturnFocus(Overlay: ComponentType<OverlayProps>) {
	it("returns focus to the element that was focused when it opened", async () => {
		const user = openFromOpener(Overlay);

		await openAndClose(user);

		expect(screen.getByRole("button", { name: "Opener" })).toHaveFocus();
	});

	it("returns focus to the opener after Close is used", async () => {
		const user = openFromOpener(Overlay);
		await user.click(screen.getByRole("button", { name: "Opener" }));
		await screen.findByRole("dialog");

		await user.click(screen.getByRole("button", { name: "Close" }));

		expect(screen.getByRole("button", { name: "Opener" })).toHaveFocus();
	});

	it("falls back to the given element when the opener has left the page", async () => {
		const user = openFromOpener(Overlay, { opener: "leaves" });

		await openAndClose(user);

		expect(screen.getByRole("button", { name: "Fallback" })).toHaveFocus();
	});

	it("falls back to the given element when the opener cannot take focus", async () => {
		const user = openFromOpener(Overlay, { opener: "turns-inert" });

		await openAndClose(user);

		expect(screen.getByRole("button", { name: "Fallback" })).toHaveFocus();
	});

	it("leaves focus out of an unusable fallback when the opener is gone", async () => {
		const user = openFromOpener(Overlay, {
			fallback: "inert",
			opener: "leaves",
		});

		await openAndClose(user);

		expect(screen.getByRole("button", { name: "Fallback" })).not.toHaveFocus();
	});
}

/** The behaviour a dialog and a sheet share: open, dismiss, trap focus, return focus. */
export function registerOverlaySuite(
	Overlay: ComponentType<OverlayProps>,
	options: { describedByDescription: boolean }
) {
	describe("as an overlay", () => {
		it("is a dialog named by its title while open", () => {
			renderOpen(Overlay);

			expect(overlay()).toBeInTheDocument();
		});

		it("has no dialog in the page while closed", () => {
			render(
				<Overlay
					isOpen={false}
					onDismiss={vi.fn()}
					returnFocusRef={{ current: null }}
				>
					x
				</Overlay>
			);

			expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		});

		it("shows its children inside", () => {
			renderOpen(Overlay);

			expect(overlay()).toContainElement(
				screen.getByRole("button", { name: "Inner action" })
			);
		});

		it("shows the description text, and announces it only where it should", () => {
			renderOpen(Overlay);

			expect(screen.getByText("Overlay description")).toBeVisible();
			expect(overlay()).toHaveAccessibleDescription(
				options.describedByDescription ? "Overlay description" : ""
			);
		});

		registerDismissals(Overlay);
		registerFocus(Overlay);
		registerReturnFocus(Overlay);
	});
}
