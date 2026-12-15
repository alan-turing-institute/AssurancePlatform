import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, {
	PointerEventsCheckLevel,
} from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCaseSharingModal } from "@/hooks/use-case-sharing-modal";
import { toastError } from "@/lib/toast";
import { captureLogs } from "../../../src/__tests__/helpers/capture-logs";
import { mockRefresh } from "../../../src/__tests__/mocks/next-navigation-mocks";
import {
	CASE_ID,
	ENG_TEAM,
	emailField,
	type Handler,
	json,
	networkError,
	OPS_TEAM,
	OWNER,
	openSharing,
	PERMISSIONS,
	pendingAnswer,
	permissionsAnswer,
	renderSharingHost,
	requestsTo,
	resetSharingStores,
	SHARE,
	sentBody,
	setItemKind,
	stubFetch,
	submitShare,
	TEAMS,
	teamsAnswer,
	unreadableAnswer,
	VIC,
} from "../../../src/__tests__/utils/case-sharing-kit";

vi.mock("@/lib/toast", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/toast")>()),
	toastError: vi.fn(),
}));

const FAILED_TO_LOAD = /Failed to load/;
// A reload that takes long enough for the dialog to show its spinner.
const slowAnswer = () =>
	new Promise<Response>((resolve) => {
		setTimeout(() => resolve(json({ owner: OWNER })), 50);
	});
const ALREADY = { message: "User already has access to this case" };
const PERM_PATH = `/api/cases/${CASE_ID}/permissions`;
const VIC_PATH = `${PERM_PATH}/${VIC.id}`;
const TEAM_ROW = { id: "tp-eng", permission: "EDIT", team: ENG_TEAM };
const TEAM_PATH = `${PERM_PATH}/${TEAM_ROW.id}`;

const setup = () =>
	userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never });
type User = ReturnType<typeof setup>;

const withVic = () => permissionsAnswer({ user_permissions: [VIC] });
const withTeamRow = () => permissionsAnswer({ team_permissions: [TEAM_ROW] });
const permissionLevel = () =>
	screen.getByRole("combobox", { name: "Permission Level" });
const lastCombobox = () =>
	screen.getAllByRole("combobox").at(-1) as HTMLElement;

async function chooseLevel(user: User, select: HTMLElement, label: string) {
	await user.click(select);
	await user.click(await screen.findByRole("option", { name: label }));
}

async function openTeamTab(user: User) {
	await user.click(screen.getByRole("tab", { name: "Share with Team" }));
}

async function openMenuAndRemove(user: User) {
	await user.click(screen.getByRole("button", { name: "More options" }));
	await user.click(
		await screen.findByRole("menuitem", { name: "Remove access" })
	);
}

async function openWith(routes: Parameters<typeof stubFetch>[0]) {
	const stub = stubFetch(routes);
	const user = setup();
	renderSharingHost();
	await openSharing(user);
	return { user, ...stub };
}

beforeEach(() => {
	resetSharingStores();
	mockRefresh.mockClear();
	vi.mocked(toastError).mockClear();
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("loading when the dialog opens", () => {
	it("requests the access list and the teams once each", async () => {
		const { fetchMock } = await openWith({});

		expect(requestsTo(fetchMock, "GET", PERM_PATH)).toHaveLength(1);
		expect(requestsTo(fetchMock, "GET", "/api/teams")).toHaveLength(1);
	});

	it("sends nothing while there is no case id", () => {
		const { fetchMock } = stubFetch({});
		renderSharingHost();

		act(() => useCaseSharingModal.setState({ isOpen: true, caseId: null }));

		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("shows no spinner for the teams request", async () => {
		const pending = pendingAnswer();
		stubFetch({ [TEAMS]: pending.handler });
		const user = setup();
		renderSharingHost();

		await openSharing(user);

		expect(screen.getByRole("tablist")).toBeInTheDocument();
		pending.finish(json([]));
	});

	it("lists the owner, people and teams from the answer", async () => {
		await openWith({
			[PERMISSIONS]: permissionsAnswer({
				user_permissions: [VIC],
				team_permissions: [TEAM_ROW],
			}),
		});

		expect(screen.getByText("Olivia Owner")).toBeInTheDocument();
		expect(screen.getByText("Vic Viewer")).toBeInTheDocument();
		expect(screen.getByText("Engineering")).toBeInTheDocument();
	});

	it("treats a missing people or teams list as empty", async () => {
		await openWith({ [PERMISSIONS]: () => json({ owner: OWNER }) });

		expect(screen.getByText("Olivia Owner")).toBeInTheDocument();
		expect(screen.queryByText("Teams with access")).not.toBeInTheDocument();
	});

	it("clears a notice left from an earlier opening", async () => {
		const { user, routes } = await openWith({ [PERMISSIONS]: withVic() });
		routes[SHARE] = () => json(ALREADY);
		await submitShare(user, "vic@example.com");
		await screen.findByRole("status");
		await user.keyboard("{Escape}");

		await user.click(screen.getByRole("button", { name: "Open sharing" }));
		await screen.findByRole("tab", { name: "Share by Email" });

		expect(screen.queryByRole("status")).not.toBeInTheDocument();
	});
});

describe("when loading fails", () => {
	it("lists nothing and shows no message when the access list answers with an error status", async () => {
		await openWith({ [PERMISSIONS]: () => json({}, 500) });

		expect(screen.getByRole("tablist")).toBeInTheDocument();
		expect(screen.queryByText("People with access")).not.toBeInTheDocument();
		expect(screen.queryByText(FAILED_TO_LOAD)).not.toBeInTheDocument();
	});

	it("says Failed to load permissions, with a toast, when the server cannot be reached", async () => {
		await openWith({ [PERMISSIONS]: networkError });

		expect(screen.getByText("Failed to load permissions")).toBeInTheDocument();
		expect(toastError).toHaveBeenCalledWith("Failed to load permissions");
	});

	it("treats a teams error status as no teams, without a message", async () => {
		const { user } = await openWith({ [TEAMS]: () => json({}, 500) });

		await openTeamTab(user);

		expect(
			screen.getByText("You are not a member of any teams")
		).toBeInTheDocument();
		expect(screen.queryByText(FAILED_TO_LOAD)).not.toBeInTheDocument();
	});

	it("says Failed to load teams, with a toast, when the teams cannot be reached", async () => {
		await openWith({ [TEAMS]: networkError });

		expect(screen.getByText("Failed to load teams")).toBeInTheDocument();
		expect(toastError).toHaveBeenCalledWith("Failed to load teams");
	});
});

describe("the team tab", () => {
	it("does not offer teams that already have access", async () => {
		const { user } = await openWith({
			[PERMISSIONS]: withTeamRow(),
			[TEAMS]: teamsAnswer([ENG_TEAM, OPS_TEAM]),
		});

		await openTeamTab(user);
		const panel = screen.getByRole("tabpanel");

		expect(within(panel).getByText("Operations")).toBeInTheDocument();
		expect(within(panel).queryByText("Engineering")).not.toBeInTheDocument();
	});
});

describe("sharing by email", () => {
	it("sends the trimmed, lower-case email and the chosen level", async () => {
		const { user, fetchMock, routes } = await openWith({});
		routes[SHARE] = () => json({});

		await user.type(emailField(), "Bob@Example.COM");
		await chooseLevel(user, permissionLevel(), "Can edit");
		await user.click(screen.getByRole("button", { name: "Share" }));

		await waitFor(() =>
			expect(requestsTo(fetchMock, "POST", PERM_PATH)).toHaveLength(1)
		);
		expect(sentBody(requestsTo(fetchMock, "POST", PERM_PATH)[0])).toEqual({
			type: "user",
			email: "bob@example.com",
			permission: "EDIT",
		});
	});

	it("clears the earlier error as the next request starts", async () => {
		const pending = pendingAnswer();
		const { user, routes } = await openWith({
			[SHARE]: () => json({ error: "Nope" }, 400),
		});
		await submitShare(user, "bob@example.com");
		await screen.findByText("Nope");
		routes[SHARE] = pending.handler;

		await user.click(screen.getByRole("button", { name: "Share" }));

		await waitFor(() => expect(screen.queryByText("Nope")).toBeNull());
		pending.finish(json({}));
	});

	it("on success empties the field, resets the level, reloads the list and refreshes the page", async () => {
		const { user, fetchMock, routes } = await openWith({
			[SHARE]: () => json({}),
		});
		routes[PERMISSIONS] = slowAnswer;
		await user.type(emailField(), "bob@example.com");
		await chooseLevel(user, permissionLevel(), "Admin");

		await user.click(screen.getByRole("button", { name: "Share" }));

		await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(emailField()).toHaveValue(""));
		await waitFor(() =>
			expect(permissionLevel()).toHaveTextContent("Can view")
		);
		expect(requestsTo(fetchMock, "GET", PERM_PATH)).toHaveLength(2);
		expect(screen.queryByRole("status")).not.toBeInTheDocument();
	});

	it("shows the invite link the server gives", async () => {
		const { user } = await openWith({
			[SHARE]: () => json({ invite_url: "https://tea.test/invite/xyz" }),
		});

		await submitShare(user, "new@example.org");

		expect(await screen.findByRole("textbox")).toHaveValue(
			"https://tea.test/invite/xyz"
		);
	});

	it("says who owns the case when the owner is shared with again, ignoring case and spaces", async () => {
		const { user } = await openWith({ [SHARE]: () => json(ALREADY) });

		await submitShare(user, "OLIVIA@example.com");

		expect(await screen.findByRole("status")).toHaveTextContent(
			"Olivia Owner owns this case."
		);
	});

	it("says the owner owns the pattern when a pattern is open", async () => {
		setItemKind("PATTERN");
		const { user } = await openWith({ [SHARE]: () => json(ALREADY) });

		await submitShare(user, "olivia@example.com");

		expect(await screen.findByRole("status")).toHaveTextContent(
			"Olivia Owner owns this pattern."
		);
	});

	it("names the existing level when a listed person is shared with again, and keeps the form as typed", async () => {
		const edit = { ...VIC, permission: "EDIT" };
		const { user } = await openWith({
			[PERMISSIONS]: permissionsAnswer({ user_permissions: [edit] }),
			[SHARE]: () => json(ALREADY),
		});

		await submitShare(user, "vic@example.com");

		expect(await screen.findByRole("status")).toHaveTextContent(
			"Vic Viewer already has access (Can edit). To change it, use the menu beside their name below."
		);
		expect(emailField()).toHaveValue("vic@example.com");
		expect(screen.getAllByRole("combobox")[1]).toHaveTextContent("Can edit");
	});

	it("shows the plain error when the address matches nobody listed", async () => {
		const { user } = await openWith({ [SHARE]: () => json(ALREADY) });

		await submitShare(user, "stranger@example.org");

		expect(
			await screen.findByText("User already has access to this case")
		).toBeInTheDocument();
		expect(screen.queryByRole("status")).not.toBeInTheDocument();
	});

	it("shows the server's error text for an error status", async () => {
		const { user } = await openWith({
			[SHARE]: () => json({ error: "Not allowed here" }, 403),
		});

		await submitShare(user, "bob@example.com");

		expect(await screen.findByText("Not allowed here")).toBeInTheDocument();
	});

	it("shows Failed to share case when the error status carries no text", async () => {
		const { user } = await openWith({ [SHARE]: () => json({}, 500) });

		await submitShare(user, "bob@example.com");

		expect(await screen.findByText("Failed to share case")).toBeInTheDocument();
	});

	it.each([
		["cannot be reached", networkError],
		["is not readable", unreadableAnswer],
	])("shows a generic error when the server %s", async (_label, handler) => {
		const { user } = await openWith({ [SHARE]: handler });

		await submitShare(user, "bob@example.com");

		expect(
			await screen.findByText("An error occurred while sharing")
		).toBeInTheDocument();
	});
});

describe("sharing with a team", () => {
	const teamRoutes = () => ({ [TEAMS]: teamsAnswer([OPS_TEAM]) });

	async function shareWithOps(routes: Parameters<typeof stubFetch>[0]) {
		const opened = await openWith({ ...teamRoutes(), ...routes });
		await openTeamTab(opened.user);
		await chooseLevel(opened.user, screen.getByRole("combobox"), "Can comment");
		return opened;
	}

	it("sends the team id and level, then reloads and refreshes", async () => {
		const { fetchMock } = await shareWithOps({ [SHARE]: () => json({}) });

		await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(1));
		expect(sentBody(requestsTo(fetchMock, "POST", PERM_PATH)[0])).toEqual({
			type: "team",
			teamId: "team-ops",
			permission: "COMMENT",
		});
		expect(requestsTo(fetchMock, "GET", PERM_PATH)).toHaveLength(2);
	});

	it("shows nothing and refreshes nothing on an error status", async () => {
		const { fetchMock } = await shareWithOps({ [SHARE]: () => json({}, 500) });

		await waitFor(() =>
			expect(requestsTo(fetchMock, "POST", PERM_PATH)).toHaveLength(1)
		);
		expect(mockRefresh).not.toHaveBeenCalled();
		expect(toastError).not.toHaveBeenCalled();
	});

	it("raises a toast when the server cannot be reached", async () => {
		await shareWithOps({ [SHARE]: networkError });

		await waitFor(() =>
			expect(toastError).toHaveBeenCalledWith("Failed to share with team")
		);
	});
});

describe("changing a level", () => {
	it("sends the new level for a person, then reloads and refreshes", async () => {
		const { user, fetchMock } = await openWith({
			[PERMISSIONS]: withVic(),
			[`PATCH ${VIC_PATH}`]: () => json({}),
		});

		await chooseLevel(user, lastCombobox(), "Admin");

		await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(1));
		expect(sentBody(requestsTo(fetchMock, "PATCH", VIC_PATH)[0])).toEqual({
			permission: "ADMIN",
			type: "user",
		});
		expect(requestsTo(fetchMock, "GET", PERM_PATH)).toHaveLength(2);
	});

	it("sends type team for a team row", async () => {
		const { user, fetchMock } = await openWith({
			[PERMISSIONS]: withTeamRow(),
			[`PATCH ${TEAM_PATH}`]: () => json({}),
		});

		await chooseLevel(user, lastCombobox(), "Can view");

		await waitFor(() =>
			expect(requestsTo(fetchMock, "PATCH", TEAM_PATH)).toHaveLength(1)
		);
		expect(sentBody(requestsTo(fetchMock, "PATCH", TEAM_PATH)[0])).toEqual({
			permission: "VIEW",
			type: "team",
		});
	});

	it("shows nothing and keeps the chosen level on an error status", async () => {
		const { user, fetchMock } = await openWith({
			[PERMISSIONS]: withVic(),
			[`PATCH ${VIC_PATH}`]: () => json({}, 500),
		});

		await chooseLevel(user, lastCombobox(), "Admin");

		await waitFor(() =>
			expect(requestsTo(fetchMock, "PATCH", VIC_PATH)).toHaveLength(1)
		);
		expect(lastCombobox()).toHaveTextContent("Admin");
		expect(mockRefresh).not.toHaveBeenCalled();
		expect(toastError).not.toHaveBeenCalled();
	});

	it("raises a toast when the server cannot be reached", async () => {
		const { user } = await openWith({
			[PERMISSIONS]: withVic(),
			[`PATCH ${VIC_PATH}`]: networkError,
		});

		await chooseLevel(user, lastCombobox(), "Admin");

		await waitFor(() =>
			expect(toastError).toHaveBeenCalledWith("Failed to update permission")
		);
	});
});

describe("removing access", () => {
	it("deletes a person with type=user and no body, then reloads and refreshes", async () => {
		const { user, fetchMock } = await openWith({
			[PERMISSIONS]: withVic(),
			[`DELETE ${VIC_PATH}?type=user`]: () => json({}),
		});

		await openMenuAndRemove(user);

		await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(1));
		const [call] = requestsTo(fetchMock, "DELETE", `${VIC_PATH}?type=user`);
		expect((call?.[1] as RequestInit).body).toBeUndefined();
		expect(requestsTo(fetchMock, "GET", PERM_PATH)).toHaveLength(2);
	});

	it("deletes a team with type=team", async () => {
		const { user, fetchMock } = await openWith({
			[PERMISSIONS]: withTeamRow(),
			[`DELETE ${TEAM_PATH}?type=team`]: () => json({}),
		});

		await openMenuAndRemove(user);

		await waitFor(() =>
			expect(
				requestsTo(fetchMock, "DELETE", `${TEAM_PATH}?type=team`)
			).toHaveLength(1)
		);
	});

	it("shows nothing on an error status", async () => {
		const { user, fetchMock } = await openWith({
			[PERMISSIONS]: withVic(),
			[`DELETE ${VIC_PATH}?type=user`]: () => json({}, 500),
		});

		await openMenuAndRemove(user);

		await waitFor(() =>
			expect(
				requestsTo(fetchMock, "DELETE", `${VIC_PATH}?type=user`)
			).toHaveLength(1)
		);
		expect(mockRefresh).not.toHaveBeenCalled();
		expect(toastError).not.toHaveBeenCalled();
	});

	it("raises a toast when the server cannot be reached", async () => {
		const { user } = await openWith({
			[PERMISSIONS]: withVic(),
			[`DELETE ${VIC_PATH}?type=user`]: networkError,
		});

		await openMenuAndRemove(user);

		await waitFor(() =>
			expect(toastError).toHaveBeenCalledWith("Failed to revoke permission")
		);
	});
});

describe("the invite link", () => {
	const inviteRoutes = () => ({
		[SHARE]: () => json({ invite_url: "https://tea.test/invite/xyz" }),
	});

	it("copies the link, shows Copied, and goes back to Copy invite link after 2 seconds", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		stubFetch(inviteRoutes());
		const user = userEvent.setup({
			advanceTimers: vi.advanceTimersByTime,
			pointerEventsCheck: PointerEventsCheckLevel.Never,
		});
		renderSharingHost();
		await openSharing(user);
		await submitShare(user, "new@example.org");

		await user.click(
			await screen.findByRole("button", { name: "Copy invite link" })
		);

		expect(await navigator.clipboard.readText()).toBe(
			"https://tea.test/invite/xyz"
		);
		expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
		await act(() => vi.advanceTimersByTimeAsync(1500));
		expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
		await act(() => vi.advanceTimersByTimeAsync(600));
		expect(
			screen.getByRole("button", { name: "Copy invite link" })
		).toBeInTheDocument();
	});

	it("clears the link and empties the form with Can view selected on Share with someone else", async () => {
		const { user } = await openWith(inviteRoutes());
		await user.type(emailField(), "new@example.org");
		await chooseLevel(user, permissionLevel(), "Admin");
		await user.click(screen.getByRole("button", { name: "Share" }));

		await user.click(
			await screen.findByRole("button", { name: "Share with someone else" })
		);

		expect(emailField()).toHaveValue("");
		expect(permissionLevel()).toHaveTextContent("Can view");
		expect(screen.queryByRole("textbox", { name: "" })).not.toBeInTheDocument();
	});
});

const OTHER = {
	id: "perm-other",
	permission: "ADMIN",
	user: { id: "user-other", username: "Otto Other", email: "otto@example.com" },
};

describe("saying who has access when sharing again", () => {
	it("keeps the only listed person's level at Can view when sharing again", async () => {
		const { user, fetchMock } = await openWith({
			[PERMISSIONS]: withVic(),
			[SHARE]: () => json(ALREADY),
		});

		await submitShare(user, " Vic@Example.com ");
		await screen.findByRole("status");

		const formLevel = permissionLevel();
		const listedLevels = screen
			.getAllByRole("combobox")
			.filter((level) => level !== formLevel);
		expect(listedLevels).toHaveLength(1);
		expect(listedLevels[0]).toHaveTextContent("Can view");
		expect(
			fetchMock.mock.calls.some(([, init]) => init?.method === "PATCH")
		).toBe(false);
	});

	it.each([
		["VIEW", "Can view"],
		["COMMENT", "Can comment"],
		["ADMIN", "Admin"],
	])("names the level %s as %s", async (level, label) => {
		const { user } = await openWith({
			[PERMISSIONS]: permissionsAnswer({
				user_permissions: [{ ...VIC, permission: level }],
			}),
			[SHARE]: () => json(ALREADY),
		});

		await submitShare(user, "vic@example.com");

		expect(await screen.findByRole("status")).toHaveTextContent(
			`Vic Viewer already has access (${label}).`
		);
	});

	it("names the person whose address was typed, not the first one listed", async () => {
		const { user } = await openWith({
			[PERMISSIONS]: permissionsAnswer({ user_permissions: [VIC, OTHER] }),
			[SHARE]: () => json(ALREADY),
		});

		await submitShare(user, "otto@example.com");

		expect(await screen.findByRole("status")).toHaveTextContent(
			"Otto Other already has access (Admin)."
		);
	});

	it("shows the plain error for an address nobody listed has, even with people listed", async () => {
		const { user } = await openWith({
			[PERMISSIONS]: permissionsAnswer({ user_permissions: [VIC, OTHER] }),
			[SHARE]: () => json(ALREADY),
		});

		await submitShare(user, "stranger@example.org");

		expect(
			await screen.findByText("User already has access to this case")
		).toBeInTheDocument();
		expect(screen.queryByRole("status")).not.toBeInTheDocument();
	});

	it("shows the plain error when the access list could not be loaded", async () => {
		const { user } = await openWith({
			[PERMISSIONS]: () => json({}, 500),
			[SHARE]: () => json(ALREADY),
		});

		await submitShare(user, "vic@example.com");

		expect(
			await screen.findByText("User already has access to this case")
		).toBeInTheDocument();
		expect(screen.queryByRole("status")).not.toBeInTheDocument();
	});

	it("clears the notice as the next share request starts", async () => {
		const pending = pendingAnswer();
		const { user, routes } = await openWith({
			[PERMISSIONS]: withVic(),
			[SHARE]: () => json(ALREADY),
		});
		await submitShare(user, "vic@example.com");
		await screen.findByRole("status");
		routes[SHARE] = pending.handler;

		await user.click(screen.getByRole("button", { name: "Share" }));

		await waitFor(() =>
			expect(screen.queryByRole("status")).not.toBeInTheDocument()
		);
		pending.finish(json({}));
	});
});

describe("opening the dialog again", () => {
	it("clears an error left from an earlier opening", async () => {
		const { user } = await openWith({
			[SHARE]: () => json({ error: "Nope" }, 400),
		});
		await submitShare(user, "bob@example.com");
		await screen.findByText("Nope");
		await user.keyboard("{Escape}");

		await user.click(screen.getByRole("button", { name: "Open sharing" }));
		await screen.findByRole("tab", { name: "Share by Email" });

		expect(screen.queryByText("Nope")).not.toBeInTheDocument();
	});

	it("shows the email form again instead of an invite link from an earlier opening", async () => {
		const { user } = await openWith({
			[SHARE]: () => json({ invite_url: "https://tea.test/invite/xyz" }),
		});
		await submitShare(user, "new@example.org");
		await screen.findByRole("button", { name: "Copy invite link" });
		await user.keyboard("{Escape}");

		await user.click(screen.getByRole("button", { name: "Open sharing" }));
		await screen.findByRole("tab", { name: "Share by Email" });

		expect(emailField()).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Copy invite link" })
		).not.toBeInTheDocument();
	});
});

describe("when there is no case id", () => {
	it("shows the tabs rather than a spinner", () => {
		stubFetch({});
		renderSharingHost();

		act(() => useCaseSharingModal.setState({ isOpen: true, caseId: null }));

		expect(screen.getByRole("tablist")).toBeInTheDocument();
	});

	it("sends nothing for any action on the list once the case id is gone", async () => {
		const { user, fetchMock } = await openWith({
			[PERMISSIONS]: withVic(),
			[TEAMS]: teamsAnswer([OPS_TEAM]),
		});
		act(() => useCaseSharingModal.setState({ caseId: null }));
		const before = fetchMock.mock.calls.length;

		await submitShare(user, "bob@example.com");
		await chooseLevel(user, lastCombobox(), "Admin");
		await openMenuAndRemove(user);
		await openTeamTab(user);
		await chooseLevel(
			user,
			screen.getAllByRole("combobox")[0] as HTMLElement,
			"Admin"
		);
		await act(() => new Promise((resolve) => setTimeout(resolve, 30)));

		expect(fetchMock.mock.calls.length).toBe(before);
	});
});

describe("the team tab when the access list could not be loaded", () => {
	it("still offers the user's teams", async () => {
		const { user } = await openWith({
			[PERMISSIONS]: () => json({}, 500),
			[TEAMS]: teamsAnswer([OPS_TEAM]),
		});

		await openTeamTab(user);

		expect(
			within(screen.getByRole("tabpanel")).getByText("Operations")
		).toBeInTheDocument();
	});
});

describe("what is sent", () => {
	const contentType = (call: unknown[] | undefined) =>
		new Headers((call?.[1] as RequestInit).headers).get("Content-Type");

	it("tells the server a share by email is JSON", async () => {
		const { user, fetchMock } = await openWith({ [SHARE]: () => json({}) });

		await submitShare(user, "bob@example.com");

		await waitFor(() =>
			expect(requestsTo(fetchMock, "POST", PERM_PATH)).toHaveLength(1)
		);
		expect(contentType(requestsTo(fetchMock, "POST", PERM_PATH)[0])).toBe(
			"application/json"
		);
	});

	it("tells the server a share with a team is JSON", async () => {
		const { user, fetchMock } = await openWith({
			[TEAMS]: teamsAnswer([OPS_TEAM]),
			[SHARE]: () => json({}),
		});
		await openTeamTab(user);
		await chooseLevel(user, screen.getByRole("combobox"), "Can comment");

		await waitFor(() =>
			expect(requestsTo(fetchMock, "POST", PERM_PATH)).toHaveLength(1)
		);
		expect(contentType(requestsTo(fetchMock, "POST", PERM_PATH)[0])).toBe(
			"application/json"
		);
	});

	it("tells the server a level change is JSON", async () => {
		const { user, fetchMock } = await openWith({
			[PERMISSIONS]: withVic(),
			[`PATCH ${VIC_PATH}`]: () => json({}),
		});

		await chooseLevel(user, lastCombobox(), "Admin");

		await waitFor(() =>
			expect(requestsTo(fetchMock, "PATCH", VIC_PATH)).toHaveLength(1)
		);
		expect(contentType(requestsTo(fetchMock, "PATCH", VIC_PATH)[0])).toBe(
			"application/json"
		);
	});
});

describe("what is logged when a request cannot be made", () => {
	const failing = (route: string, extra: Record<string, Handler> = {}) =>
		openWith({ [route]: networkError, ...extra });

	const scenarios: [string, () => Promise<void>][] = [
		[
			"Failed to fetch permissions",
			() => failing(PERMISSIONS).then(() => undefined),
		],
		["Failed to fetch teams", () => failing(TEAMS).then(() => undefined)],
		[
			"Failed to share case by email",
			async () => {
				const { user } = await failing(SHARE);
				await submitShare(user, "bob@example.com");
			},
		],
		[
			"Failed to share with team",
			async () => {
				const { user } = await failing(SHARE, {
					[TEAMS]: teamsAnswer([OPS_TEAM]),
				});
				await openTeamTab(user);
				await chooseLevel(user, screen.getByRole("combobox"), "Admin");
			},
		],
		[
			"Failed to update permission",
			async () => {
				const { user } = await failing(`PATCH ${VIC_PATH}`, {
					[PERMISSIONS]: withVic(),
				});
				await chooseLevel(user, lastCombobox(), "Admin");
			},
		],
		[
			"Failed to revoke permission",
			async () => {
				const { user } = await failing(`DELETE ${VIC_PATH}?type=user`, {
					[PERMISSIONS]: withVic(),
				});
				await openMenuAndRemove(user);
			},
		],
	];

	it.each(
		scenarios
	)("writes %s to the log with the error", async (message, run) => {
		const logs = captureLogs();
		try {
			await run();
			await waitFor(() =>
				expect(logs.entries.some((e) => e.msg === message)).toBe(true)
			);
		} finally {
			logs.restore();
		}

		const entry = logs.entries.find((e) => e.msg === message);
		expect(entry?.level).toBe("error");
		expect(entry?.component).toBe("use-case-permissions");
		expect(JSON.stringify(entry)).toContain("network down");
	});
});
