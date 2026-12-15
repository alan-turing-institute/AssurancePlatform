import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	ENG_TEAM,
	OPS_TEAM,
	resetSharingStores,
	setItemKind,
	VIC,
	watchImageRequests,
} from "../../../src/__tests__/utils/case-sharing-kit";
import {
	AvailableTeamsList,
	TeamPermissionRow,
	UserPermissionRow,
} from "../_case-sharing/permission-components";

const initials = (name: string) => name.slice(0, 2).toUpperCase();
const TEAM_ROW = { id: "tp-1", permission: "EDIT", team: ENG_TEAM };

beforeEach(() => {
	resetSharingStores();
});

function renderUserRow(permission = VIC) {
	const onUpdate = vi.fn();
	const onRevoke = vi.fn();
	render(
		<UserPermissionRow
			getInitials={initials}
			onRevoke={onRevoke}
			onUpdate={onUpdate}
			permission={permission}
		/>
	);
	return { onUpdate, onRevoke };
}

function renderTeamRow() {
	const onUpdate = vi.fn();
	const onRevoke = vi.fn();
	render(
		<TeamPermissionRow
			onRevoke={onRevoke}
			onUpdate={onUpdate}
			permission={TEAM_ROW}
		/>
	);
	return { onUpdate, onRevoke };
}

describe("UserPermissionRow", () => {
	it("shows the person's initials, username and email, and asks for no image", () => {
		const images = watchImageRequests();
		renderUserRow();
		images.stop();

		expect(images.requested).toEqual([]);
		expect(screen.getByText("VI")).toBeInTheDocument();
		expect(screen.getByText("Vic Viewer")).toBeInTheDocument();
		expect(screen.getByText("vic@example.com")).toBeInTheDocument();
	});

	it.each([
		["VIEW", "Can view"],
		["COMMENT", "Can comment"],
		["EDIT", "Can edit"],
		["ADMIN", "Admin"],
	])("shows level %s as %s", (level, label) => {
		renderUserRow({ ...VIC, permission: level });

		expect(screen.getByRole("combobox")).toHaveTextContent(label);
	});

	it("reports the row id and new level when a different level is chosen", async () => {
		const user = userEvent.setup();
		const { onUpdate } = renderUserRow();

		await user.click(screen.getByRole("combobox"));
		await user.click(await screen.findByRole("option", { name: "Can edit" }));

		expect(onUpdate).toHaveBeenCalledExactlyOnceWith("perm-vic", "EDIT");
	});

	it("reports each level by its own code", async () => {
		const user = userEvent.setup();
		const { onUpdate } = renderUserRow();

		for (const [label, code] of [
			["Can comment", "COMMENT"],
			["Admin", "ADMIN"],
		]) {
			await user.click(screen.getByRole("combobox"));
			await user.click(await screen.findByRole("option", { name: label }));
			expect(onUpdate).toHaveBeenLastCalledWith("perm-vic", code);
		}
	});

	it("offers one menu item, Remove access, which revokes at once", async () => {
		const user = userEvent.setup();
		const { onRevoke } = renderUserRow();

		await user.click(screen.getByRole("button", { name: "More options" }));
		const items = await screen.findAllByRole("menuitem");
		expect(items.map((item) => item.textContent)).toEqual(["Remove access"]);
		await user.click(items[0] as HTMLElement);

		expect(onRevoke).toHaveBeenCalledExactlyOnceWith("perm-vic");
		expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
	});
});

describe("TeamPermissionRow", () => {
	it("shows the team's name and the word Team", () => {
		renderTeamRow();

		expect(screen.getByText("Engineering")).toBeInTheDocument();
		expect(screen.getByText("Team")).toBeInTheDocument();
	});

	it("shows the current level and reports a change with the row id", async () => {
		const user = userEvent.setup();
		const { onUpdate } = renderTeamRow();
		expect(screen.getByRole("combobox")).toHaveTextContent("Can edit");

		await user.click(screen.getByRole("combobox"));
		await user.click(await screen.findByRole("option", { name: "Admin" }));

		expect(onUpdate).toHaveBeenCalledExactlyOnceWith("tp-1", "ADMIN");
	});

	it("revokes through Remove access in its More options menu", async () => {
		const user = userEvent.setup();
		const { onRevoke } = renderTeamRow();

		await user.click(screen.getByRole("button", { name: "More options" }));
		await user.click(
			await screen.findByRole("menuitem", { name: "Remove access" })
		);

		expect(onRevoke).toHaveBeenCalledExactlyOnceWith("tp-1");
	});
});

describe("AvailableTeamsList", () => {
	it("shows one row per team with its initial letter, name and a Share select", () => {
		render(
			<AvailableTeamsList
				onShareWithTeam={vi.fn()}
				teams={[ENG_TEAM, OPS_TEAM]}
				userTeamsCount={2}
			/>
		);

		expect(screen.getByText("E")).toBeInTheDocument();
		expect(screen.getByText("Engineering")).toBeInTheDocument();
		expect(screen.getByText("O")).toBeInTheDocument();
		expect(screen.getByText("Operations")).toBeInTheDocument();
		const selects = screen.getAllByRole("combobox");
		expect(selects).toHaveLength(2);
		expect(selects[0]).toHaveTextContent("Share");
	});

	it("reports the team id and chosen level", async () => {
		const user = userEvent.setup();
		const onShareWithTeam = vi.fn();
		render(
			<AvailableTeamsList
				onShareWithTeam={onShareWithTeam}
				teams={[ENG_TEAM, OPS_TEAM]}
				userTeamsCount={2}
			/>
		);

		await user.click(screen.getAllByRole("combobox")[1] as HTMLElement);
		await user.click(
			await screen.findByRole("option", { name: "Can comment" })
		);

		expect(onShareWithTeam).toHaveBeenCalledExactlyOnceWith(
			"team-ops",
			"COMMENT"
		);
	});

	it("says the user is in no teams when there are none to offer and none joined", () => {
		render(
			<AvailableTeamsList
				onShareWithTeam={vi.fn()}
				teams={[]}
				userTeamsCount={0}
			/>
		);

		expect(
			screen.getByText("You are not a member of any teams")
		).toBeInTheDocument();
	});

	it("says the case is already shared with all the user's teams", () => {
		render(
			<AvailableTeamsList
				onShareWithTeam={vi.fn()}
				teams={[]}
				userTeamsCount={2}
			/>
		);

		expect(
			screen.getByText("This case is already shared with all your teams")
		).toBeInTheDocument();
	});

	it("uses the word pattern when a pattern is open", () => {
		setItemKind("PATTERN");
		render(
			<AvailableTeamsList
				onShareWithTeam={vi.fn()}
				teams={[]}
				userTeamsCount={2}
			/>
		);

		expect(
			screen.getByText("This pattern is already shared with all your teams")
		).toBeInTheDocument();
	});
});
