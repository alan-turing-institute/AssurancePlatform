import { screen, waitFor, within } from "@testing-library/react";
import userEvent, {
	PointerEventsCheckLevel,
} from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCaseSharingModal } from "@/hooks/use-case-sharing-modal";
import {
	ENG_TEAM,
	json,
	OWNER,
	openSharing,
	PERMISSIONS,
	pendingAnswer,
	permissionsAnswer,
	renderSharingHost,
	resetSharingStores,
	SHARE,
	shareButton,
	stubFetch,
	submitShare,
	TEAMS,
	teamsAnswer,
	VIC,
	watchImageRequests,
} from "../../../src/__tests__/utils/case-sharing-kit";

vi.mock("@/lib/toast", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/toast")>()),
	toastError: vi.fn(),
}));

const setup = () =>
	userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never });

const dialog = () => screen.getByRole("dialog", { name: "Share Case" });
const permissionLevel = () =>
	screen.getByRole("combobox", { name: "Permission Level" });
const withVic = () =>
	permissionsAnswer({
		user_permissions: [VIC],
		team_permissions: [],
	});

beforeEach(() => {
	resetSharingStores();
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("CaseSharingDialog header and loading", () => {
	it("is named Share Case and described as sharing with individuals or teams", async () => {
		stubFetch({});
		const user = setup();
		renderSharingHost();

		await openSharing(user);

		expect(dialog()).toHaveAccessibleDescription(
			"Share this case with individuals or teams"
		);
	});

	it("shows no tabs while the access list loads, then both tabs", async () => {
		const pending = pendingAnswer();
		stubFetch({ [PERMISSIONS]: pending.handler });
		const user = setup();
		renderSharingHost();

		await user.click(screen.getByRole("button", { name: "Open sharing" }));

		expect(dialog()).toBeInTheDocument();
		expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
		pending.finish(
			json({ owner: { id: "o", username: "O", email: "o@x.org" } })
		);
		expect(
			await screen.findByRole("tab", { name: "Share by Email" })
		).toBeInTheDocument();
	});
});

describe("CaseSharingDialog tabs and form", () => {
	it("has Share by Email selected first and Share with Team second, moved between by arrow keys", async () => {
		stubFetch({});
		const user = setup();
		renderSharingHost();
		await openSharing(user);
		const email = screen.getByRole("tab", { name: "Share by Email" });
		const team = screen.getByRole("tab", { name: "Share with Team" });

		expect(email).toHaveAttribute("aria-selected", "true");
		email.focus();
		await user.keyboard("{ArrowRight}");
		expect(team).toHaveAttribute("aria-selected", "true");
		await user.keyboard("{ArrowLeft}");
		expect(email).toHaveAttribute("aria-selected", "true");
	});

	it("offers an email field, a permission level showing Can view, and a Share button", async () => {
		stubFetch({});
		const user = setup();
		renderSharingHost();
		await openSharing(user);

		expect(screen.getByLabelText("Email Address")).toHaveAttribute(
			"placeholder",
			"colleague@example.com"
		);
		expect(permissionLevel()).toHaveTextContent("Can view");
		expect(shareButton()).toBeInTheDocument();
	});

	it("offers Can view, Can comment, Can edit and Admin in that order", async () => {
		stubFetch({});
		const user = setup();
		renderSharingHost();
		await openSharing(user);

		await user.click(permissionLevel());

		const options = within(await screen.findByRole("listbox")).getAllByRole(
			"option"
		);
		expect(options.map((o) => o.textContent)).toEqual([
			"Can view",
			"Can comment",
			"Can edit",
			"Admin",
		]);
	});

	it("says the email is required and sends nothing when it is empty", async () => {
		const { fetchMock } = stubFetch({});
		const user = setup();
		renderSharingHost();
		await openSharing(user);

		await user.click(shareButton());

		expect(await screen.findByText("Email is required")).toBeInTheDocument();
		expect(
			fetchMock.mock.calls.some(([, init]) => init?.method === "POST")
		).toBe(false);
	});

	it("rejects an address the form does not accept and sends nothing", async () => {
		const { fetchMock } = stubFetch({});
		const user = setup();
		renderSharingHost();
		await openSharing(user);

		await submitShare(user, "a@b");

		expect(
			await screen.findByText("Please enter a valid email address")
		).toBeInTheDocument();
		expect(
			fetchMock.mock.calls.some(([, init]) => init?.method === "POST")
		).toBe(false);
	});

	it("rejects an address longer than 254 characters", async () => {
		const { fetchMock } = stubFetch({});
		const user = setup();
		renderSharingHost();
		await openSharing(user);

		await user.click(screen.getByLabelText("Email Address"));
		await user.paste(`${"a".repeat(250)}@example.org`);
		await user.click(shareButton());

		expect(
			await screen.findByText("Email must be less than 254 characters")
		).toBeInTheDocument();
		expect(
			fetchMock.mock.calls.some(([, init]) => init?.method === "POST")
		).toBe(false);
	});

	it("replaces the form with the invite panel when the server gives an invite link", async () => {
		stubFetch({
			[SHARE]: () => json({ invite_url: "https://tea.test/invite/abc" }),
		});
		const user = setup();
		renderSharingHost();
		await openSharing(user);

		await submitShare(user, "new@example.org");

		expect(
			await screen.findByText(
				"User not found. Share this invite link with them:"
			)
		).toBeInTheDocument();
		expect(screen.queryByLabelText("Email Address")).not.toBeInTheDocument();
	});

	it("keeps Share enabled while a request is in flight", async () => {
		const pending = pendingAnswer();
		stubFetch({ [SHARE]: pending.handler });
		const user = setup();
		renderSharingHost();
		await openSharing(user);

		await submitShare(user, "new@example.org");

		expect(shareButton()).toBeEnabled();
		expect(shareButton()).not.toHaveAttribute("aria-disabled");
		pending.finish(json({}));
	});
});

describe("CaseSharingDialog people with access", () => {
	it("lists the owner first with initials, name, email and the word Owner, and no controls", async () => {
		stubFetch({});
		const user = setup();
		renderSharingHost();
		await openSharing(user);

		const heading = screen.getByRole("heading", { name: "People with access" });
		expect(heading).toBeInTheDocument();
		expect(screen.getByText("OO")).toBeInTheDocument();
		expect(screen.getByText("Olivia Owner")).toBeInTheDocument();
		expect(screen.getByText("olivia@example.com")).toBeInTheDocument();
		expect(screen.getByText("Owner")).toBeInTheDocument();
		expect(screen.getAllByRole("combobox")).toHaveLength(1);
		expect(
			screen.queryByRole("button", { name: "More options" })
		).not.toBeInTheDocument();
	});

	it("lists each collaborator after the owner with their own level control and menu", async () => {
		stubFetch({ [PERMISSIONS]: withVic() });
		const user = setup();
		renderSharingHost();
		await openSharing(user);

		const text = dialog().textContent ?? "";
		expect(text.indexOf("Olivia Owner")).toBeLessThan(
			text.indexOf("Vic Viewer")
		);
		expect(screen.getByText("vic@example.com")).toBeInTheDocument();
		expect(screen.getAllByRole("combobox")[1]).toHaveTextContent("Can view");
		expect(
			screen.getByRole("button", { name: "More options" })
		).toBeInTheDocument();
	});

	it("shows Teams with access only when a team has access", async () => {
		const withTeam = permissionsAnswer({
			team_permissions: [{ id: "tp1", permission: "EDIT", team: ENG_TEAM }],
		});
		stubFetch({ [PERMISSIONS]: withTeam });
		const user = setup();
		renderSharingHost();
		await openSharing(user);

		expect(
			screen.getByRole("heading", { name: "Teams with access" })
		).toBeInTheDocument();
		expect(screen.getByText("Engineering")).toBeInTheDocument();
	});

	it("shows no Teams with access heading when no team has access", async () => {
		stubFetch({});
		const user = setup();
		renderSharingHost();
		await openSharing(user);

		expect(
			screen.queryByRole("heading", { name: "Teams with access" })
		).not.toBeInTheDocument();
	});

	it.each([
		["Vic Viewer", "VV"],
		["madonna", "M"],
		["ann bee cee", "AB"],
	])("shows %s with initials %s", async (username, initials) => {
		const person = { ...VIC, user: { ...VIC.user, username } };
		stubFetch({
			[PERMISSIONS]: permissionsAnswer({ user_permissions: [person] }),
		});
		const user = setup();
		renderSharingHost();
		await openSharing(user);

		expect(screen.getByText(initials, { exact: true })).toBeInTheDocument();
	});

	it("shows avatars as initials only and requests no image", async () => {
		const { fetchMock } = stubFetch({ [PERMISSIONS]: withVic() });
		const images = watchImageRequests();
		const user = setup();
		renderSharingHost();
		await openSharing(user);
		images.stop();

		expect(images.requested).toEqual([]);
		expect(document.querySelectorAll("img")).toHaveLength(0);
		expect(screen.queryAllByRole("img")).toHaveLength(0);
		const urls = fetchMock.mock.calls.map(([url]) => String(url));
		expect(urls.every((url) => url.startsWith("/api/"))).toBe(true);
		expect(urls.some((url) => url.includes("example.com"))).toBe(false);
	});
});

describe("CaseSharingDialog dismissing", () => {
	it("closes only the open Permission Level list on a press elsewhere", async () => {
		stubFetch({});
		const user = setup();
		renderSharingHost();
		await openSharing(user);
		await user.click(permissionLevel());
		await screen.findByRole("listbox");

		await user.click(document.body);

		await waitFor(() =>
			expect(screen.queryByRole("listbox")).not.toBeInTheDocument()
		);
		expect(dialog()).toBeInTheDocument();
		expect(useCaseSharingModal.getState().isOpen).toBe(true);
	});

	it("closes the list on the first Escape and the dialog on the second", async () => {
		stubFetch({});
		const user = setup();
		renderSharingHost();
		await openSharing(user);
		await user.click(permissionLevel());
		await screen.findByRole("listbox");

		await user.keyboard("{Escape}");
		expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
		expect(dialog()).toBeInTheDocument();
		await user.keyboard("{Escape}");

		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	});

	it("closes a row's More options menu on the first Escape and the dialog on the second", async () => {
		stubFetch({ [PERMISSIONS]: withVic() });
		const user = setup();
		renderSharingHost();
		await openSharing(user);
		await user.click(screen.getByRole("button", { name: "More options" }));
		await screen.findByRole("menu");

		await user.keyboard("{Escape}");
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
		expect(dialog()).toBeInTheDocument();
		await user.keyboard("{Escape}");

		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	});

	it("closes with the Close button", async () => {
		stubFetch({});
		const user = setup();
		renderSharingHost();
		await openSharing(user);

		await user.click(screen.getByRole("button", { name: "Close" }));

		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		expect(useCaseSharingModal.getState().isOpen).toBe(false);
	});

	it("closes on Escape when nothing inside is open", async () => {
		stubFetch({});
		const user = setup();
		renderSharingHost();
		await openSharing(user);

		await user.keyboard("{Escape}");

		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	});

	it("closes on a pointer press outside it", async () => {
		stubFetch({});
		const user = setup();
		renderSharingHost();
		await openSharing(user);

		await user.click(document.body);

		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	});

	it("returns focus to the element that had it when the dialog opened", async () => {
		stubFetch({});
		const user = setup();
		renderSharingHost();
		await openSharing(user);

		await user.keyboard("{Escape}");

		expect(screen.getByRole("button", { name: "Open sharing" })).toHaveFocus();
	});
});

describe("CaseSharingDialog after the access list reloads", () => {
	it("flashes the spinner and returns on Share by Email even from the team tab", async () => {
		const reload = pendingAnswer();
		const { routes } = stubFetch({
			[PERMISSIONS]: withVic(),
			[TEAMS]: teamsAnswer([ENG_TEAM]),
		});
		routes["PATCH /api/cases/case-1/permissions/perm-vic"] = () => {
			routes[PERMISSIONS] = reload.handler;
			return json({});
		};
		const user = setup();
		renderSharingHost();
		await openSharing(user);
		await user.click(screen.getByRole("tab", { name: "Share with Team" }));
		expect(
			screen.getByRole("tab", { name: "Share with Team" })
		).toHaveAttribute("aria-selected", "true");

		await user.click(screen.getAllByRole("combobox").at(-1) as HTMLElement);
		await user.click(await screen.findByRole("option", { name: "Admin" }));

		await waitFor(() => expect(screen.queryByRole("tablist")).toBeNull());
		reload.finish(
			json({ owner: OWNER, user_permissions: [VIC], team_permissions: [] })
		);
		await waitFor(() =>
			expect(
				screen.getByRole("tab", { name: "Share by Email" })
			).toHaveAttribute("aria-selected", "true")
		);
	});
});
