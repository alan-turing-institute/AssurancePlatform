import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	type Mock,
	vi,
} from "vitest";
import { useCreateTeamModal } from "@/hooks/modal-hooks";
import { useInviteMemberModal } from "@/hooks/use-invite-member-modal";
import {
	LEAVES_FORM_UNSENT,
	pressButton,
	SENDS_FORM,
	stubFetchOk,
} from "@/src/__tests__/utils/form-cancel-kit";
import { CreateTeamDialog } from "../create-team-dialog";
import { InviteMemberDialog } from "../invite-member-dialog";

// The shared test setup replaces the Radix dialog with an inline stand-in that
// renders its content only while open, and replaces the modal stores with
// stand-ins that are always closed. These tests use the real create-team store
// so each test can open the dialog and see Cancel close it.
vi.mock("@/hooks/modal-hooks", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/hooks/modal-hooks")>()),
}));

const CANCEL = /cancel/i;
const TEAM_NAME = /team name/i;
const CREATE_TEAM = /create team/i;
const EMAIL = /email address/i;
const ADD_MEMBER = /add member/i;

async function openCreateTeamFilledIn() {
	useCreateTeamModal.getState().onOpen();
	render(<CreateTeamDialog />);
	await userEvent.type(
		screen.getByRole("textbox", { name: TEAM_NAME }),
		"Red Team"
	);
}

async function openInviteMemberFilledIn() {
	useInviteMemberModal.getState().onOpen("t1");
	render(<InviteMemberDialog />);
	await userEvent.type(
		screen.getByRole("textbox", { name: EMAIL }),
		"kai@example.com"
	);
}

describe("team dialogs: Cancel does not create or invite", () => {
	let fetchMock: Mock;

	beforeEach(() => {
		fetchMock = stubFetchOk({ id: "t1" });
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		useCreateTeamModal.getState().onClose();
		useInviteMemberModal.getState().onClose();
	});

	it("Cancel in Create New Team closes the dialog without creating a team", async () => {
		await openCreateTeamFilledIn();

		expect(await pressButton(CANCEL)).toEqual(LEAVES_FORM_UNSENT);

		expect(useCreateTeamModal.getState().isOpen).toBe(false);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("Create Team still sends the create request", async () => {
		await openCreateTeamFilledIn();

		expect(await pressButton(CREATE_TEAM)).toEqual(SENDS_FORM);

		expect(fetchMock).toHaveBeenCalledWith(
			"/api/teams",
			expect.objectContaining({ method: "POST" })
		);
	});

	it("Cancel in Add Team Member closes the dialog without inviting anyone", async () => {
		await openInviteMemberFilledIn();

		expect(await pressButton(CANCEL)).toEqual(LEAVES_FORM_UNSENT);

		expect(useInviteMemberModal.getState().isOpen).toBe(false);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("Add Member still sends the invite request", async () => {
		await openInviteMemberFilledIn();

		expect(await pressButton(ADD_MEMBER)).toEqual(SENDS_FORM);

		expect(fetchMock).toHaveBeenCalledWith(
			"/api/teams/t1/members",
			expect.objectContaining({ method: "POST" })
		);
	});
});
