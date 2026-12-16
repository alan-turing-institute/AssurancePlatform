import { completionStatus, startCompletion } from "@codemirror/autocomplete";
import { EditorView } from "@codemirror/view";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportCase } from "@/actions/export-case";
import { toast } from "@/lib/toast";
import useStore from "@/store/store";
import JsonViewPanel from "../json-view-panel";

const ROOT_ID = "11111111-1111-4111-8111-111111111111";

function sampleExport() {
	return {
		version: "1.0" as const,
		exportedAt: "2026-09-14T10:00:00.000Z",
		case: { name: "Test Case", description: "A case" },
		tree: {
			id: ROOT_ID,
			type: "GOAL" as const,
			name: "G1",
			description: "Root goal",
			inSandbox: false,
			children: [],
		},
	};
}

vi.mock("@/actions/export-case", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/actions/export-case")>();
	return {
		...actual,
		exportCase: vi.fn(async () => ({ data: sampleExport() })),
	};
});

vi.mock("@/lib/case", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/case")>();
	return {
		...actual,
		fetchAndRefreshCase: vi.fn(async () => null),
	};
});

vi.mock("@/lib/toast", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/toast")>();
	return { ...actual, toast: vi.fn() };
});

function resetStore(): void {
	useStore.setState({
		assuranceCase: {
			id: "case-1",
			name: "Test Case",
			type: "assurance-case",
			permissions: "manage",
			createdDate: new Date().toISOString(),
			comments: [],
		},
	});
}

describe("JsonViewPanel — full-screen toggle", () => {
	beforeEach(() => {
		resetStore();
	});

	it("Escape cancels a pending completion without leaving full screen", async () => {
		const user = userEvent.setup();
		const onClose = vi.fn();
		render(<JsonViewPanel isOpen={true} onClose={onClose} />);
		const toggle = await screen.findByRole("button", {
			name: "Enter full screen",
		});
		await user.click(toggle);
		const content = await screen.findByText("Root goal", { exact: false });
		const view = EditorView.findFromDOM(content);
		if (!view) {
			throw new Error("Expected a mounted JSON editor");
		}

		// Send Escape to the sheet synchronously, before the completion query runs.
		startCompletion(view);
		expect(completionStatus(view.state)).toBe("pending");
		fireEvent.keyDown(view.contentDOM, { key: "Escape" });
		expect(onClose).not.toHaveBeenCalled();
		expect(toggle).toHaveAttribute("aria-pressed", "true");
		expect(completionStatus(view.state)).toBeNull();
	});

	it("enters full screen via the toolbar button, and Esc exits without closing the panel", async () => {
		const user = userEvent.setup();
		const onClose = vi.fn();
		render(<JsonViewPanel isOpen={true} onClose={onClose} />);

		const enterButton = await screen.findByRole("button", {
			name: "Enter full screen",
		});
		await user.click(enterButton);

		const exitButton = await screen.findByRole("button", {
			name: "Exit full screen",
		});
		expect(exitButton).toHaveAttribute("aria-pressed", "true");

		// Round 2 fix: full screen exits via Radix's own onEscapeKeyDown
		// (SheetContent forwards it to DialogPrimitive.Content), not a
		// competing listener of ours — Radix calls our callback as part of
		// its own handling and checks event.defaultPrevented before closing,
		// so there's no listener-ordering race to get wrong. The unit tests
		// run the real Radix Dialog, so this exercises that actual contract.
		// jsdom's Radix + native-event plumbing still isn't a real browser,
		// though — e2e/json-editor.spec.ts is what proves this in one.
		await user.keyboard("{Escape}");

		await waitFor(() => {
			expect(
				screen.getByRole("button", { name: "Enter full screen" })
			).toHaveAttribute("aria-pressed", "false");
		});

		// The panel itself must still be open — Esc only left full screen.
		expect(onClose).not.toHaveBeenCalled();
		expect(
			screen.getByRole("button", { name: "Enter full screen" })
		).toHaveFocus();
	});
});

describe("JsonViewPanel — wrap toggle (real CodeMirror effect)", () => {
	beforeEach(() => {
		resetStore();
	});

	it("adds and removes CodeMirror's own cm-lineWrapping class, not just the button state", async () => {
		const user = userEvent.setup();
		render(<JsonViewPanel isOpen={true} onClose={vi.fn()} />);

		const wrapButton = await screen.findByRole("button", {
			name: "Enable line wrap",
		});
		const content = document.querySelector(".cm-content");
		expect(content).not.toBeNull();
		expect(content).not.toHaveClass("cm-lineWrapping");

		await user.click(wrapButton);

		await waitFor(() => {
			expect(document.querySelector(".cm-content")).toHaveClass(
				"cm-lineWrapping"
			);
		});

		await user.click(screen.getByRole("button", { name: "Disable line wrap" }));

		await waitFor(() => {
			expect(document.querySelector(".cm-content")).not.toHaveClass(
				"cm-lineWrapping"
			);
		});
	});
});

describe("JsonViewPanel — full-screen width", () => {
	beforeEach(() => {
		resetStore();
	});

	it("leaves no narrower max-width utility active, at any breakpoint prefix, while full screen", async () => {
		const user = userEvent.setup();
		render(<JsonViewPanel isOpen={true} onClose={vi.fn()} />);

		const enterButton = await screen.findByRole("button", {
			name: "Enter full screen",
		});
		await user.click(enterButton);

		const dialog = screen.getByRole("dialog");
		// The sheet primitive's own default (sm:max-w-sm, sheetVariants
		// side="left") and this component's own non-full-screen breakpoints
		// (sm:max-w-xl, md:max-w-2xl, lg:max-w-3xl) must all be neutralised —
		// a bare "max-w-none" only beats the unprefixed case; twMerge
		// doesn't dedupe classes that don't share the same prefix.
		expect(dialog.className).not.toMatch(MAX_W_SM_PATTERN);
		expect(dialog.className).not.toMatch(MAX_W_XL_PATTERN);
		expect(dialog.className).not.toMatch(MAX_W_3XL_PATTERN);
	});
});

describe("JsonViewPanel — schema-aware linting (mounted)", () => {
	beforeEach(() => {
		resetStore();
	});

	it("shows a schema-error mark for a violation only the schema-aware linter would catch", async () => {
		// Deliberately not "type": "GOALZ" (an invalid ElementType enum):
		// that's ALSO rejected by the pre-existing Zod-driven lintExtension
		// (hooks/use-json-validation.ts), via the exact same
		// .cm-lintRange-error class, so it wouldn't actually go red if
		// schemaAwareExtensions were dropped from the panel — the one thing
		// this test exists to catch. An unknown property at the envelope
		// root is schema-only: CaseExportNestedSchema silently strips
		// properties it doesn't model rather than rejecting them (see the
		// comment on that schema explaining why), but the JSON Schema's own
		// additionalProperties: false does not.
		const dataWithBogusField = { ...sampleExport(), bogusField: true };
		vi.mocked(exportCase).mockResolvedValueOnce({
			data: dataWithBogusField,
		});

		render(<JsonViewPanel isOpen={true} onClose={vi.fn()} />);

		// codemirror-json-schema's linter debounces its first pass longer
		// than RTL's default waitFor timeout, so it's raised explicitly here.
		await waitFor(
			() => {
				expect(document.querySelector(".cm-lintRange-error")).not.toBeNull();
			},
			{ timeout: 3000 }
		);
	});
});

const MAX_W_SM_PATTERN = /(^|\s)(sm:|md:|lg:)?max-w-sm(\s|$)/;
const MAX_W_XL_PATTERN = /(^|\s)(sm:|md:|lg:)?max-w-xl(\s|$)/;
const MAX_W_3XL_PATTERN = /(^|\s)(sm:|md:|lg:)?max-w-3xl(\s|$)/;

describe("JsonViewPanel — Format button (real content effect)", () => {
	beforeEach(() => {
		resetStore();
	});

	it("re-indents a minified buffer to 2-space JSON", async () => {
		const user = userEvent.setup();
		render(<JsonViewPanel isOpen={true} onClose={vi.fn()} />);

		const content = await waitFor(() => {
			const el = document.querySelector(".cm-content");
			expect(el).not.toBeNull();
			expect(el?.textContent).toContain("Root goal");
			return el as HTMLElement;
		});

		await user.click(content);
		await user.keyboard("{Control>}a{/Control}");
		const minified = JSON.stringify(sampleExport());
		// Paste, not keyboard() — the JSON text is full of `{`/`}`, which
		// user-event's keyboard() parses as its own key-description syntax.
		await user.paste(minified);

		await waitFor(() => {
			expect(docText(content)).toBe(minified);
		});
		// Confirms the buffer really is on one line before Format runs.
		expect(docLines(content)).toHaveLength(1);

		const formatButton = screen.getByRole("button", { name: "Format JSON" });
		expect(formatButton).toBeEnabled();
		await user.click(formatButton);

		await waitFor(() => {
			expect(docLines(content).length).toBeGreaterThan(1);
		});
		expect(docText(content)).toBe(JSON.stringify(sampleExport(), null, 2));
	});
});

const CLAIM_A_ID = "22222222-2222-4222-8222-222222222222";
const CLAIM_B_ID = "33333333-3333-4333-8333-333333333333";

function exportWithTwoClaims(order: "ab" | "ba") {
	const claim = (id: string, name: string) => ({
		id,
		type: "PROPERTY_CLAIM" as const,
		name,
		description: `Claim ${name}`,
		inSandbox: false,
		children: [],
	});
	const a = claim(CLAIM_A_ID, "P1");
	const b = claim(CLAIM_B_ID, "P2");
	const base = sampleExport();
	return {
		...base,
		tree: { ...base.tree, children: order === "ab" ? [a, b] : [b, a] },
	};
}

describe("JsonViewPanel — edits that change only layout", () => {
	beforeEach(() => {
		resetStore();
	});

	afterEach(() => {
		vi.mocked(exportCase).mockImplementation((async () => ({
			data: sampleExport(),
		})) as unknown as typeof exportCase);
	});

	async function pasteAndSettle(
		original: ReturnType<typeof exportWithTwoClaims>,
		pasted: string
	) {
		const user = userEvent.setup();
		vi.mocked(exportCase).mockImplementation((async () => ({
			data: original,
		})) as unknown as typeof exportCase);
		render(<JsonViewPanel isOpen={true} onClose={vi.fn()} />);

		const content = await waitFor(() => {
			const el = document.querySelector(".cm-content");
			expect(el).not.toBeNull();
			expect(el?.textContent).toContain("Claim P1");
			return el as HTMLElement;
		});

		await user.click(content);
		await user.keyboard("{Control>}a{/Control}");
		await user.paste(pasted);

		await waitFor(() => {
			expect(screen.getByRole("button", { name: "Discard" })).toBeEnabled();
		});
		await waitFor(() => {
			expect(screen.queryByText("Validating...")).not.toBeInTheDocument();
		});
	}

	it("reads No changes with Apply disabled after a minified paste of the same content", async () => {
		const original = exportWithTwoClaims("ab");
		await pasteAndSettle(original, JSON.stringify(original));

		expect(screen.getByText("No changes")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: APPLY_PATTERN })).toBeDisabled();
		expect(screen.getByRole("button", { name: "Discard" })).toBeEnabled();
	});

	it("reads No changes with Apply disabled after sibling claims are reordered", async () => {
		const original = exportWithTwoClaims("ab");
		await pasteAndSettle(
			original,
			JSON.stringify(exportWithTwoClaims("ba"), null, 2)
		);

		expect(screen.getByText("No changes")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: APPLY_PATTERN })).toBeDisabled();
		expect(screen.getByRole("button", { name: "Discard" })).toBeEnabled();
	});
});

const APPLY_PATTERN = /^Apply$/;

/**
 * Body of a fetch call the mock captured — `sendBatchUpdate` always sends
 * `Content-Type: application/json` with a JSON string body, never `FormData`
 * or a `Blob`, so a plain string cast is safe here without re-implementing
 * `RequestInit`'s full union.
 */
function requestBody(call: unknown[]): {
	changes: unknown[];
	expectedVersion: string;
} {
	const init = call[1] as RequestInit;
	return JSON.parse(init.body as string);
}

describe("JsonViewPanel — Apply after a rejection", () => {
	beforeEach(() => {
		resetStore();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("a second Apply, after the document is corrected, sends the corrected diff and does not resend the rejected body", async () => {
		const user = userEvent.setup();

		// First Apply is rejected the way `rejectDeclaredAsCited` rejects a
		// hand-set AS_CITED (element-service.ts) — a plain 400, no
		// conflictDetected, matching the staging reproduction.
		const fetchMock = vi.fn(() =>
			Promise.resolve({
				ok: false,
				json: () =>
					Promise.resolve({
						error:
							"assertionStatus cannot be set to AS_CITED: it is derived automatically",
					}),
			} as Response)
		);
		vi.stubGlobal("fetch", fetchMock);

		render(<JsonViewPanel isOpen={true} onClose={vi.fn()} />);

		const content = await waitFor(() => {
			const el = document.querySelector(".cm-content");
			expect(el).not.toBeNull();
			expect(el?.textContent).toContain("Root goal");
			return el as HTMLElement;
		});

		const rejectedDoc = sampleExport();
		rejectedDoc.tree = {
			...rejectedDoc.tree,
			assertionStatus: "AS_CITED",
		} as typeof rejectedDoc.tree;

		await user.click(content);
		await user.keyboard("{Control>}a{/Control}");
		await user.paste(JSON.stringify(rejectedDoc, null, 2));

		await waitFor(() => {
			expect(screen.getByRole("button", { name: APPLY_PATTERN })).toBeEnabled();
		});
		await user.click(screen.getByRole("button", { name: APPLY_PATTERN }));

		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
		const firstCall = fetchMock.mock.calls[0];
		if (!firstCall) {
			throw new Error("fetch was not called for the first Apply");
		}
		const firstBody = requestBody(firstCall);
		expect(firstBody.changes).toEqual([
			{
				type: "update",
				elementId: ROOT_ID,
				data: {
					assertionStatus: "AS_CITED",
				},
			},
		]);

		// Correct the document: revert assertionStatus AND make an unrelated
		// edit, exactly as the staging reproduction did. Apply is clicked
		// only once it re-enables — the earlier bug re-enabled it on the
		// stale `isValid` from the FIRST pass, well before the debounced
		// revalidation of this new content had run, which is what let a
		// fast click resend the rejected body.
		const correctedDoc = sampleExport();
		correctedDoc.tree = {
			...correctedDoc.tree,
			name: "G1-corrected",
		} as typeof correctedDoc.tree;

		await user.click(content);
		await user.keyboard("{Control>}a{/Control}");
		await user.paste(JSON.stringify(correctedDoc, null, 2));

		await waitFor(() => {
			expect(screen.getByRole("button", { name: APPLY_PATTERN })).toBeEnabled();
		});
		await user.click(screen.getByRole("button", { name: APPLY_PATTERN }));

		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		const secondCall = fetchMock.mock.calls[1];
		if (!secondCall) {
			throw new Error("fetch was not called for the second Apply");
		}
		const secondBody = requestBody(secondCall);

		expect(secondBody.changes).toEqual([
			{
				type: "update",
				elementId: ROOT_ID,
				data: {
					name: "G1-corrected",
				},
			},
		]);
		expect(secondBody).not.toEqual(firstBody);
	});
});

const CONFLICT_TEXT = "Conflict detected. The case changed on the server.";

/** Edits the CodeMirror buffer to `docName` and clicks Apply once it re-enables. */
async function editAndClickApply(
	user: ReturnType<typeof userEvent.setup>,
	content: HTMLElement,
	docName: string
): Promise<void> {
	const doc = sampleExport();
	doc.tree = { ...doc.tree, name: docName } as typeof doc.tree;

	await user.click(content);
	await user.keyboard("{Control>}a{/Control}");
	await user.paste(JSON.stringify(doc, null, 2));

	await waitFor(() => {
		expect(screen.getByRole("button", { name: APPLY_PATTERN })).toBeEnabled();
	});
	await user.click(screen.getByRole("button", { name: APPLY_PATTERN }));
}

describe("JsonViewPanel — 409 conflict on Apply", () => {
	beforeEach(() => {
		resetStore();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("switches the toolbar to the conflict state and preserves the draft until Refresh", async () => {
		const user = userEvent.setup();

		// The server's real shape for a rejected batch (see api-response.ts's
		// apiError()): { error, code }, never a conflictDetected field.
		const fetchMock = vi.fn(() =>
			Promise.resolve({
				ok: false,
				json: () =>
					Promise.resolve({
						error: "Case was modified by another user",
						code: "CONFLICT",
					}),
			} as Response)
		);
		vi.stubGlobal("fetch", fetchMock);

		render(<JsonViewPanel isOpen={true} onClose={vi.fn()} />);

		const content = await waitFor(() => {
			const el = document.querySelector(".cm-content");
			expect(el).not.toBeNull();
			expect(el?.textContent).toContain("Root goal");
			return el as HTMLElement;
		});

		await editAndClickApply(user, content, "G1-edited");

		await waitFor(() => {
			expect(screen.getByText(CONFLICT_TEXT)).toBeInTheDocument();
		});
		expect(screen.getByRole("button", { name: "Refresh" })).toBeInTheDocument();

		// Apply/Discard/Copy are replaced by Refresh — the draft is preserved,
		// not silently discarded, until Refresh is actually clicked.
		expect(
			screen.queryByRole("button", { name: APPLY_PATTERN })
		).not.toBeInTheDocument();
		expect(docText(content)).toContain("G1-edited");
	});

	it("keeps the conflict state and the draft when the clipboard copy fails on Refresh", async () => {
		const user = userEvent.setup();

		const fetchMock = vi.fn(() =>
			Promise.resolve({
				ok: false,
				json: () =>
					Promise.resolve({
						error: "Case was modified by another user",
						code: "CONFLICT",
					}),
			} as Response)
		);
		vi.stubGlobal("fetch", fetchMock);

		// Stubbed via vi.stubGlobal (not Object.defineProperty directly on
		// `navigator`) so the describe's existing `vi.unstubAllGlobals()`
		// afterEach restores the real navigator even if this test throws.
		const writeText = vi.fn(() => Promise.reject(new Error("denied")));
		vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });

		render(<JsonViewPanel isOpen={true} onClose={vi.fn()} />);

		const content = await waitFor(() => {
			const el = document.querySelector(".cm-content");
			expect(el).not.toBeNull();
			expect(el?.textContent).toContain("Root goal");
			return el as HTMLElement;
		});

		await editAndClickApply(user, content, "G1-edited");

		await waitFor(() => {
			expect(screen.getByText(CONFLICT_TEXT)).toBeInTheDocument();
		});

		// `exportCase` (what `fetchJson` calls) has run once so far, from the
		// panel's initial load. If Refresh proceeded past the failed copy it
		// would run a second time.
		const exportCallsBeforeRefresh = vi.mocked(exportCase).mock.calls.length;

		await user.click(screen.getByRole("button", { name: "Refresh" }));

		await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));

		expect(vi.mocked(exportCase).mock.calls.length).toBe(
			exportCallsBeforeRefresh
		);
		expect(screen.getByText(CONFLICT_TEXT)).toBeInTheDocument();
		expect(docText(content)).toContain("G1-edited");
	});
});

describe("JsonViewPanel — a rule refusal on Apply", () => {
	beforeEach(() => {
		resetStore();
		vi.mocked(toast).mockClear();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("shows the server's reason, not the concurrent-edit conflict, and keeps Apply", async () => {
		const user = userEvent.setup();
		const reason = "A case can only have one goal claim";
		vi.stubGlobal(
			"fetch",
			vi.fn(() =>
				Promise.resolve({
					ok: false,
					json: () => Promise.resolve({ error: reason, code: "UNPROCESSABLE" }),
				} as Response)
			)
		);

		render(<JsonViewPanel isOpen={true} onClose={vi.fn()} />);

		const content = await waitFor(() => {
			const el = document.querySelector(".cm-content");
			expect(el).not.toBeNull();
			expect(el?.textContent).toContain("Root goal");
			return el as HTMLElement;
		});

		await editAndClickApply(user, content, "G1-edited");

		await waitFor(() =>
			expect(toast).toHaveBeenCalledWith(
				expect.objectContaining({
					variant: "destructive",
					title: "Failed to apply changes",
					description: reason,
				})
			)
		);
		expect(screen.queryByText(CONFLICT_TEXT)).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: APPLY_PATTERN })).toBeEnabled();
	});
});

/**
 * jsdom doesn't implement `Range.getClientRects()`, so CodeMirror's
 * fallback text-metrics measurement (a temporary `.cm-line` dummy it
 * appends to measure char width — see `measureTextSize` in
 * `@codemirror/view`) throws before it can remove that dummy, leaking an
 * absolutely-positioned "abc def ghi jkl mno pqr stu" line into the DOM.
 * This filters it out so assertions read the real document only.
 */
function docLines(content: HTMLElement): HTMLElement[] {
	return Array.from(content.querySelectorAll<HTMLElement>(".cm-line")).filter(
		(line) => line.style.position !== "absolute"
	);
}

function docText(content: HTMLElement): string {
	return docLines(content)
		.map((line) => line.textContent ?? "")
		.join("\n");
}
