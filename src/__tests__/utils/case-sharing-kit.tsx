import { render, screen } from "@testing-library/react";
import type userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import { CaseSharingDialog } from "@/components/sharing/case-sharing-dialog";
import { useCaseSharingModal } from "@/hooks/use-case-sharing-modal";
import useStore from "@/store/store";

export const CASE_ID = "case-1";

export const OWNER = {
	id: "owner-1",
	username: "Olivia Owner",
	email: "olivia@example.com",
};

export const VIC = {
	id: "perm-vic",
	permission: "VIEW",
	user: { id: "user-vic", username: "Vic Viewer", email: "vic@example.com" },
};

export const ENG_TEAM = { id: "team-eng", name: "Engineering", slug: "eng" };
export const OPS_TEAM = { id: "team-ops", name: "Operations", slug: "ops" };

export type Handler = (call: {
	init?: RequestInit;
	url: string;
}) => Response | Promise<Response>;

export function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

export const networkError: Handler = () =>
	Promise.reject(new TypeError("network down"));

export const unreadableAnswer: Handler = () =>
	new Response("<html>nope</html>", { status: 200 });

export function permissionsAnswer(
	extra: Record<string, unknown> = {}
): Handler {
	return () =>
		json({
			owner: OWNER,
			user_permissions: [],
			team_permissions: [],
			...extra,
		});
}

export function teamsAnswer(teams: unknown[]): Handler {
	return () => json(teams);
}

/** A promise-backed handler for a request the test finishes by hand. */
export function pendingAnswer() {
	let finish: (response: Response) => void = () => undefined;
	const promise = new Promise<Response>((resolve) => {
		finish = resolve;
	});
	const handler: Handler = () => promise;
	return { handler, finish };
}

function routeKey(method: string, path: string) {
	return `${method} ${path}`;
}

export const PERMISSIONS = routeKey("GET", `/api/cases/${CASE_ID}/permissions`);
export const TEAMS = routeKey("GET", "/api/teams");
export const SHARE = routeKey("POST", `/api/cases/${CASE_ID}/permissions`);

/** Replaces `fetch` at the network boundary with a table of answers by "METHOD path". */
export function stubFetch(routes: Record<string, Handler>) {
	const table: Record<string, Handler> = {
		[PERMISSIONS]: permissionsAnswer(),
		[TEAMS]: teamsAnswer([]),
		...routes,
	};
	const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		const handler = table[routeKey(init?.method ?? "GET", url)];
		return Promise.resolve(handler ? handler({ url, init }) : json({}, 404));
	});
	vi.stubGlobal("fetch", fetchMock);
	return { fetchMock, routes: table };
}

export function requestsTo(
	fetchMock: ReturnType<typeof stubFetch>["fetchMock"],
	method: string,
	path: string
) {
	return fetchMock.mock.calls.filter(
		([url, init]) => String(url) === path && (init?.method ?? "GET") === method
	);
}

export function sentBody(call: unknown[] | undefined) {
	const init = call?.[1] as RequestInit | undefined;
	return init?.body ? JSON.parse(String(init.body)) : undefined;
}

/** Records every address a script asks an image to load (the avatar library loads that way). */
export function watchImageRequests() {
	const requested: string[] = [];
	const original = Object.getOwnPropertyDescriptor(
		HTMLImageElement.prototype,
		"src"
	);
	Object.defineProperty(HTMLImageElement.prototype, "src", {
		configurable: true,
		get: original?.get,
		set(value: string) {
			requested.push(String(value));
			original?.set?.call(this, value);
		},
	});
	return {
		requested,
		stop: () => {
			if (original) {
				Object.defineProperty(HTMLImageElement.prototype, "src", original);
			}
		},
	};
}

export function setItemKind(kind: "CASE" | "PATTERN" | undefined) {
	useStore.setState({
		assuranceCase: kind ? ({ kind } as never) : null,
	});
}

export function resetSharingStores() {
	useCaseSharingModal.setState({ isOpen: false, caseId: null });
	useStore.setState({ assuranceCase: null });
}

function SharingHost() {
	const open = useCaseSharingModal((state) => state.onOpen);
	return (
		<>
			<button onClick={() => open(CASE_ID)} type="button">
				Open sharing
			</button>
			<CaseSharingDialog />
		</>
	);
}

export type User = ReturnType<typeof userEvent.setup>;

export function renderSharingHost() {
	return render(<SharingHost />);
}

/** Opens the dialog from its opener and waits for the loaded tabs. */
export async function openSharing(user: User) {
	await user.click(screen.getByRole("button", { name: "Open sharing" }));
	await screen.findByRole("tab", { name: "Share by Email" });
}

export const shareButton = () => screen.getByRole("button", { name: "Share" });
export const emailField = () => screen.getByLabelText("Email Address");

export async function submitShare(user: User, email: string) {
	await user.type(emailField(), email);
	await user.click(shareButton());
}
