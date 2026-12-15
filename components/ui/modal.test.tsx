import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Modal } from "@/components/ui/modal";
import {
	type OverlayProps,
	registerOverlaySuite,
} from "../../src/__tests__/utils/overlay-suite-kit";

function ModalUnderTest({
	children,
	isOpen,
	onDismiss,
	returnFocusRef,
}: OverlayProps) {
	return (
		<Modal
			description="Overlay description"
			isOpen={isOpen}
			onClose={onDismiss}
			returnFocusRef={returnFocusRef}
			title="Overlay title"
		>
			{children}
		</Modal>
	);
}

describe("Modal", () => {
	registerOverlaySuite(ModalUnderTest, { describedByDescription: true });

	it("is described by its description text", () => {
		render(
			<Modal description="Pick one." isOpen onClose={vi.fn()} title="Choose">
				<p>Body</p>
			</Modal>
		);

		expect(screen.getByRole("dialog", { name: "Choose" })).toHaveAccessibleDescription(
			"Pick one."
		);
	});
});
