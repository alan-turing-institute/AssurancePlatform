import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import {
	resetSharingStores,
	setItemKind,
} from "../../../src/__tests__/utils/case-sharing-kit";
import { SharingDialogHeader } from "../_case-sharing/shared-item-name";

function renderHeader() {
	return render(
		<Dialog open>
			<DialogContent>
				<SharingDialogHeader />
			</DialogContent>
		</Dialog>
	);
}

beforeEach(() => {
	resetSharingStores();
});

describe("SharingDialogHeader", () => {
	it("words itself for a pattern when a pattern is open", () => {
		setItemKind("PATTERN");
		renderHeader();

		expect(
			screen.getByRole("dialog", { name: "Share Pattern" })
		).toHaveAccessibleDescription(
			"Share this pattern with individuals or teams"
		);
	});

	it("words itself for a case for any other kind", () => {
		setItemKind("CASE");
		renderHeader();

		expect(
			screen.getByRole("dialog", { name: "Share Case" })
		).toHaveAccessibleDescription("Share this case with individuals or teams");
	});

	it("words itself for a case when nothing is loaded", () => {
		renderHeader();

		expect(
			screen.getByRole("dialog", { name: "Share Case" })
		).toHaveAccessibleDescription("Share this case with individuals or teams");
	});

	it("follows the open item changing between case and pattern", () => {
		setItemKind("CASE");
		renderHeader();

		act(() => setItemKind("PATTERN"));
		expect(
			screen.getByRole("dialog", { name: "Share Pattern" })
		).toBeInTheDocument();

		act(() => setItemKind("CASE"));
		expect(
			screen.getByRole("dialog", { name: "Share Case" })
		).toBeInTheDocument();
	});
});
