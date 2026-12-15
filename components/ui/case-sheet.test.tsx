import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import CaseSheet from "@/components/ui/case-sheet";
import {
	type OverlayProps,
	registerOverlaySuite,
} from "../../src/__tests__/utils/overlay-suite-kit";

function CaseSheetUnderTest({
	children,
	isOpen,
	onDismiss,
	returnFocusRef,
}: OverlayProps) {
	return (
		<CaseSheet
			description="Overlay description"
			isOpen={isOpen}
			onChange={(open) => {
				if (!open) {
					onDismiss();
				}
			}}
			returnFocusRef={returnFocusRef}
			title="Overlay title"
		>
			{children}
		</CaseSheet>
	);
}

describe("CaseSheet", () => {
	registerOverlaySuite(CaseSheetUnderTest, { describedByDescription: false });

	it("reports false through onChange when Close is used", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		render(
			<CaseSheet description="d" isOpen onChange={onChange} title="Assurance Case" />
		);

		await user.click(screen.getByRole("button", { name: "Close" }));

		expect(onChange).toHaveBeenCalledExactlyOnceWith(false);
	});

	it("reports false through onChange on Escape", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		render(
			<CaseSheet description="d" isOpen onChange={onChange} title="Assurance Case" />
		);

		await user.keyboard("{Escape}");

		expect(onChange).toHaveBeenCalledExactlyOnceWith(false);
	});

	it("is named by the title it is given", () => {
		render(
			<CaseSheet
				description=""
				isOpen
				onChange={vi.fn()}
				title="Update Assurance Case"
			/>
		);

		expect(
			screen.getByRole("dialog", { name: "Update Assurance Case" })
		).toBeInTheDocument();
	});
});
