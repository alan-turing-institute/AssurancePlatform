import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent, {
	PointerEventsCheckLevel,
} from "@testing-library/user-event";
import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { useCaseSharingModal } from "@/hooks/use-case-sharing-modal";
import {
	openSharing,
	renderSharingHost,
	resetSharingStores,
	stubFetch,
} from "../../../src/__tests__/utils/case-sharing-kit";

const setup = () =>
	userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never });
const permissionLevel = () =>
	screen.getByRole("combobox", { name: "Permission Level" });

async function openLevelList(user: ReturnType<typeof setup>) {
	await user.click(permissionLevel());
	await screen.findByRole("listbox");
}

const dialogIsOpen = () => useCaseSharingModal.getState().isOpen;

beforeEach(() => {
	resetSharingStores();
	stubFetch({});
});

afterEach(() => {
	vi.unstubAllGlobals();
});

afterAll(async () => {
	// Let the dialog's deferred focus return finish before jsdom is torn down.
	await new Promise((resolve) => setTimeout(resolve, 0));
});

describe("CaseSharingDialog with the Permission Level list open", () => {
	it("closes the Permission Level list on a touch press outside it", async () => {
		const user = setup();
		renderSharingHost();
		await openSharing(user);
		await openLevelList(user);

		fireEvent.pointerDown(document.body, { pointerType: "touch" });
		fireEvent.click(document.body);

		await waitFor(() =>
			expect(screen.queryByRole("listbox")).not.toBeInTheDocument()
		);
		expect(dialogIsOpen()).toBe(true);
	});
});
