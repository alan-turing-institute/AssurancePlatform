import { describe } from "vitest";
import NotesSheet from "@/components/ui/notes-sheet";
import {
	type OverlayProps,
	registerOverlaySuite,
} from "../../src/__tests__/utils/overlay-suite-kit";

function NotesSheetUnderTest({
	children,
	isOpen,
	onDismiss,
	returnFocusRef,
}: OverlayProps) {
	return (
		<NotesSheet
			description="Overlay description"
			isOpen={isOpen}
			onClose={onDismiss}
			returnFocusRef={returnFocusRef}
			title="Overlay title"
		>
			{children}
		</NotesSheet>
	);
}

describe("NotesSheet", () => {
	registerOverlaySuite(NotesSheetUnderTest, { describedByDescription: false });
});
