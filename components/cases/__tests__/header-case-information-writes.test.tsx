import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay, HttpResponse, http } from "msw";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCaseInformation } from "@/hooks/use-case-information";
import { useStatusModal } from "@/hooks/use-status-modal";
import { server } from "@/src/__tests__/mocks/server";
import useStore from "@/store/store";
import Header from "../header";

vi.mock("reactflow", () => ({
	useReactFlow: () => ({ setCenter: vi.fn() }),
	useUpdateNodeInternals: () => vi.fn(),
}));

const CASE_ID = "case-1";
const CHANGES_PATH = `/api/cases/${CASE_ID}/changes`;
const INFO_PATH = `/api/cases/${CASE_ID}/information`;
const IMAGE_PATH = `${INFO_PATH}/image`;
const VALUES = { description: "New", authors: "A", sector: "Energy" };

const INFORMATION = {
	description: "Old",
	authors: "A",
	sector: "Energy",
	featureImageUrl: "/img.png",
};

function caseWith(publishStatus: "PUBLISHED" | "DRAFT") {
	return {
		id: CASE_ID,
		name: "Test Case",
		type: "assurance-case",
		permissions: "manage",
		createdDate: new Date().toISOString(),
		comments: [],
		published: publishStatus === "PUBLISHED",
		publishStatus,
		publishedAt: "2026-08-01T00:00:00.000Z",
	};
}

function setStoreCase(publishStatus: "PUBLISHED" | "DRAFT") {
	useStore.setState({
		assuranceCase: caseWith(publishStatus),
		caseInformationVersion: 0,
	} as Partial<ReturnType<typeof useStore.getState>>);
}

/** Answers /changes: `hasChanges` is reported once `flag.value` is true. */
function serveChanges(flag: { value: boolean }, counter: { n: number }) {
	server.use(
		http.get(CHANGES_PATH, () => {
			counter.n += 1;
			return HttpResponse.json({
				hasChanges: flag.value,
				publishedAt: "2026-08-01T00:00:00.000Z",
				publishedId: "p1",
			});
		}),
		http.get(INFO_PATH, () => HttpResponse.json(INFORMATION))
	);
}

/** The real hook, mounted next to the real header. */
function Harness() {
	const info = useCaseInformation(CASE_ID);
	const [ticks, setTicks] = useState(0);
	return (
		<div>
			<button onClick={() => info.save(VALUES)} type="button">
				do-save
			</button>
			<button
				onClick={() => info.uploadFeatureImage(new File(["x"], "a.png"))}
				type="button"
			>
				do-upload
			</button>
			<button onClick={() => info.removeFeatureImage()} type="button">
				do-remove
			</button>
			<button onClick={() => setTicks(ticks + 1)} type="button">
				do-rerender
			</button>
		</div>
	);
}

function mountBoth() {
	return render(
		<>
			<Header setOpen={vi.fn()} />
			<Harness />
		</>
	);
}

async function click(name: string) {
	await userEvent.click(screen.getByRole("button", { name }));
}

const dot = () => screen.queryByTitle("Changes pending");

beforeEach(() => {
	useStatusModal.getState().onClose();
	setStoreCase("PUBLISHED");
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("Header with the real useCaseInformation: successful writes", () => {
	const writes = [
		{
			label: "save",
			button: "do-save",
			handler: () => http.put(INFO_PATH, () => HttpResponse.json(INFORMATION)),
		},
		{
			label: "image upload",
			button: "do-upload",
			handler: () =>
				http.post(IMAGE_PATH, () =>
					HttpResponse.json({ featureImageUrl: "/n.png" })
				),
		},
		{
			label: "image removal",
			button: "do-remove",
			handler: () =>
				http.delete(IMAGE_PATH, () => HttpResponse.json({ success: true })),
		},
	];

	it.each(
		writes
	)("shows the dot after a successful $label with no remount, and re-checks exactly once more", async ({
		button,
		handler,
	}) => {
		const flag = { value: false };
		const counter = { n: 0 };
		serveChanges(flag, counter);
		server.use(handler());
		mountBoth();
		await waitFor(() => expect(counter.n).toBe(1));
		expect(dot()).not.toBeInTheDocument();

		flag.value = true;
		await click(button);

		await waitFor(() => expect(dot()).toBeInTheDocument());
		await act(async () => {
			await new Promise((r) => setTimeout(r, 30));
		});
		expect(counter.n).toBe(2);
	});
});

describe("Header with the real useCaseInformation: failed writes", () => {
	const failures = [
		{
			label: "save (500)",
			button: "do-save",
			handler: () =>
				http.put(INFO_PATH, () => new HttpResponse(null, { status: 500 })),
		},
		{
			label: "save (network error)",
			button: "do-save",
			handler: () => http.put(INFO_PATH, () => HttpResponse.error()),
		},
		{
			label: "image upload (500)",
			button: "do-upload",
			handler: () =>
				http.post(IMAGE_PATH, () => new HttpResponse(null, { status: 500 })),
		},
		{
			label: "image removal (500)",
			button: "do-remove",
			handler: () =>
				http.delete(IMAGE_PATH, () => new HttpResponse(null, { status: 500 })),
		},
		{
			label: "image removal (network error)",
			button: "do-remove",
			handler: () => http.delete(IMAGE_PATH, () => HttpResponse.error()),
		},
	];

	it.each(failures)("does not re-check after a failed $label", async ({
		button,
		handler,
	}) => {
		const flag = { value: true };
		const counter = { n: 0 };
		serveChanges(flag, counter);
		server.use(handler());
		mountBoth();
		await waitFor(() => expect(counter.n).toBe(1));

		await click(button);
		await act(async () => {
			await new Promise((r) => setTimeout(r, 50));
		});

		expect(counter.n).toBe(1);
	});
});

describe("Header with the real useCaseInformation: other cases", () => {
	it("makes no /changes request for a save on a draft case", async () => {
		setStoreCase("DRAFT");
		const counter = { n: 0 };
		serveChanges({ value: true }, counter);
		server.use(http.put(INFO_PATH, () => HttpResponse.json(INFORMATION)));
		mountBoth();

		await click("do-save");
		await act(async () => {
			await new Promise((r) => setTimeout(r, 50));
		});

		expect(counter.n).toBe(0);
		expect(dot()).not.toBeInTheDocument();
	});

	it("ends with the dot shown when two saves are made in quick succession and the first check answers late", async () => {
		const state = { call: 0 };
		server.use(
			http.get(INFO_PATH, () => HttpResponse.json(INFORMATION)),
			http.put(INFO_PATH, () => HttpResponse.json(INFORMATION)),
			http.get(CHANGES_PATH, async () => {
				state.call += 1;
				const mine = state.call;
				// Check 2 is slow and stale ("no changes"); later checks are fresh.
				if (mine === 2) {
					await delay(80);
				}
				return HttpResponse.json({
					hasChanges: mine !== 2,
					publishedAt: "2026-08-01T00:00:00.000Z",
					publishedId: "p1",
				});
			})
		);
		mountBoth();
		await waitFor(() => expect(state.call).toBe(1));

		await click("do-save");
		await click("do-save");

		await waitFor(() => expect(state.call).toBe(3));
		await act(async () => {
			await new Promise((r) => setTimeout(r, 150));
		});
		expect(dot()).toBeInTheDocument();
	});

	it("causes no extra /changes requests on ordinary re-renders, before or after a write", async () => {
		const counter = { n: 0 };
		serveChanges({ value: false }, counter);
		server.use(http.put(INFO_PATH, () => HttpResponse.json(INFORMATION)));
		mountBoth();
		await waitFor(() => expect(counter.n).toBe(1));

		await click("do-rerender");
		await click("do-save");
		await waitFor(() => expect(counter.n).toBe(2));
		await click("do-rerender");
		await click("do-rerender");
		act(() => {
			useStore.setState({ nodes: [] } as Partial<
				ReturnType<typeof useStore.getState>
			>);
		});
		await act(async () => {
			await new Promise((r) => setTimeout(r, 50));
		});

		expect(counter.n).toBe(2);
	});

	it("still re-checks and clears the dot when the store's assuranceCase is replaced after a write", async () => {
		const flag = { value: false };
		const counter = { n: 0 };
		serveChanges(flag, counter);
		server.use(http.put(INFO_PATH, () => HttpResponse.json(INFORMATION)));
		mountBoth();
		await waitFor(() => expect(counter.n).toBe(1));
		flag.value = true;
		await click("do-save");
		await waitFor(() => expect(dot()).toBeInTheDocument());

		flag.value = false;
		act(() => {
			useStore.setState({
				assuranceCase: { ...caseWith("PUBLISHED"), name: "Updated" },
			} as Partial<ReturnType<typeof useStore.getState>>);
		});

		await waitFor(() => expect(dot()).not.toBeInTheDocument());
		expect(counter.n).toBe(3);
	});
});
