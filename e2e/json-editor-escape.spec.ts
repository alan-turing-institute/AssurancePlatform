import type { Locator, Page } from "@playwright/test";
import { expectNoTooltips } from "./helpers/animation";
import { expect, test } from "./helpers/auth";
import { CASE_URL_PATTERN } from "./helpers/constants";
import { CaseEditorPage } from "./pages/case-editor-page";
import { DashboardPage } from "./pages/dashboard-page";

// Escape in the case's JSON editor while the schema's completion list is
// open. Each test pastes a small document of its own into the editor and
// never presses Apply, so Simple Case is only read.

/** With the caret between the value's quotes, the schema lists "1.0" and "1.1". */
const VERSION_VALUE = '{\n  "version": ""\n}';
/** With the caret on the empty line, typing a quote lists the root's four keys. */
const EMPTY_ROOT = "{\n  \n}";
/**
 * For 75 ms after the list opens, CodeMirror passes the arrow keys to the
 * caret instead of the list, which would move the caret off the line.
 */
const LIST_INTERACTION_DELAY_MS = 150;

interface JsonEditor {
	content: Locator;
	dialog: Locator;
	list: Locator;
}

async function openCaseEditor(page: Page): Promise<CaseEditorPage> {
	const dashboard = new DashboardPage(page);
	await dashboard.goto();
	await dashboard.caseCard("Simple Case").click();
	await page.waitForURL(CASE_URL_PATTERN);
	return new CaseEditorPage(page);
}

/** Opens the JSON editor and waits for the case's export to fill it. */
async function openJsonEditor(
	page: Page,
	caseEditor: CaseEditorPage
): Promise<JsonEditor> {
	await caseEditor.jsonViewButton.click();
	const dialog = page.getByRole("dialog", { name: "JSON Editor", exact: true });
	const content = dialog.locator(".cm-content");
	await expect(content).toContainText('"tree"');
	return { content, dialog, list: dialog.getByRole("listbox") };
}

/**
 * Replaces the buffer with `doc` as one paste, so no quote or bracket is
 * auto-closed, then puts the caret at the end of the second line and presses
 * any further keys given.
 */
async function writeDocument(
	page: Page,
	editor: JsonEditor,
	doc: string,
	keys: string[] = []
): Promise<void> {
	await editor.content.click();
	await page.keyboard.press("ControlOrMeta+a");
	await page.keyboard.insertText(doc);
	for (const key of ["ArrowUp", "End", ...keys]) {
		await page.keyboard.press(key);
	}
}

/** Opens the list with Ctrl+Space between the empty version value's quotes. */
async function openVersionList(page: Page, editor: JsonEditor): Promise<void> {
	await writeDocument(page, editor, VERSION_VALUE, ["ArrowLeft"]);
	await page.keyboard.press("Control+Space");
	await expect(editor.list.getByRole("option")).toHaveText(["1.0", "1.1"]);
}

/** The caret's offset in the editor's rendered text, from the page's selection. */
function caretOffset(content: Locator): Promise<number> {
	return content.evaluate((root) => {
		const selection = root.ownerDocument.getSelection();
		if (!selection?.focusNode) {
			return -1;
		}
		const range = root.ownerDocument.createRange();
		range.setStart(root, 0);
		range.setEnd(selection.focusNode, selection.focusOffset);
		return range.toString().length;
	});
}

async function textAndCaret(
	content: Locator
): Promise<{ caret: number; text: string }> {
	return { caret: await caretOffset(content), text: await content.innerText() };
}

/**
 * Presses Escape with the list open and checks that only the list closed: the
 * editor is still open and focused, with the same text and caret. The list is
 * checked first because an editor that Escape closes keeps showing the list
 * until its closing animation ends, so the checks after it run on an editor
 * that is gone.
 */
async function escapeClosesOnlyTheList(
	page: Page,
	editor: JsonEditor
): Promise<void> {
	const before = await textAndCaret(editor.content);
	expect(before.caret).toBeGreaterThan(0);
	await expectNoTooltips(page);
	await page.keyboard.press("Escape");
	await expect(editor.list).toBeHidden();
	await expect(editor.dialog).toBeVisible();
	await expect(editor.content).toBeFocused();
	expect(await textAndCaret(editor.content)).toEqual(before);
}

test.describe("JSON editor — Escape with the completion list open", () => {
	test("Escape closes only the list opened with Ctrl+Space, and the next Escape closes the editor", async ({
		page,
	}) => {
		const editor = await openJsonEditor(page, await openCaseEditor(page));
		await openVersionList(page, editor);

		await escapeClosesOnlyTheList(page, editor);

		await page.keyboard.press("Escape");
		await expect(editor.dialog).toBeHidden();
	});

	test("in full screen, Escape closes the list, then leaves full screen, then dismisses the toggle's tooltip, then closes the editor", async ({
		page,
	}) => {
		const editor = await openJsonEditor(page, await openCaseEditor(page));
		await editor.dialog
			.getByRole("button", { name: "Enter full screen", exact: true })
			.click();
		const exitFullScreen = editor.dialog.getByRole("button", {
			name: "Exit full screen",
			exact: true,
		});
		await expect(exitFullScreen).toHaveAttribute("aria-pressed", "true");
		await openVersionList(page, editor);

		await escapeClosesOnlyTheList(page, editor);
		await expect(exitFullScreen).toHaveAttribute("aria-pressed", "true");

		await page.keyboard.press("Escape");
		const enterFullScreen = editor.dialog.getByRole("button", {
			name: "Enter full screen",
			exact: true,
		});
		await expect(enterFullScreen).toBeFocused();
		await expect(enterFullScreen).toHaveAttribute("aria-pressed", "false");
		await expect(editor.dialog).toBeVisible();

		const tooltip = page.getByRole("tooltip", {
			name: "Enter full screen",
			exact: true,
		});
		await expect(tooltip).toBeVisible();

		await page.keyboard.press("Escape");
		await expect(tooltip).toBeHidden();
		await expect(editor.dialog).toBeVisible();

		await page.keyboard.press("Escape");
		await expect(editor.dialog).toBeHidden();
	});

	test("a list opened by typing closes on Escape without inserting the option the arrow keys moved to", async ({
		page,
	}) => {
		const editor = await openJsonEditor(page, await openCaseEditor(page));
		await writeDocument(page, editor, EMPTY_ROOT);
		await page.keyboard.type('"');
		const options = editor.list.getByRole("option");
		await expect(options).toHaveCount(4);
		await expect(options.first()).toHaveAttribute("aria-selected", "true");

		await page.waitForTimeout(LIST_INTERACTION_DELAY_MS);
		await page.keyboard.press("ArrowDown");
		await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
		await expect(options.nth(1)).toContainText("exportedAt");

		await escapeClosesOnlyTheList(page, editor);
		await expect(editor.content).not.toContainText("exportedAt");

		await page.keyboard.press("Escape");
		await expect(editor.dialog).toBeHidden();
	});

	test("after the editor is closed with the list open, the reopened editor closes on Escape and Escape closes only a new list", async ({
		page,
	}) => {
		const caseEditor = await openCaseEditor(page);
		const first = await openJsonEditor(page, caseEditor);
		await openVersionList(page, first);
		await first.dialog
			.getByRole("button", { name: "Close", exact: true })
			.click();
		await expect(first.dialog).toBeHidden();

		// Opening focuses a toolbar button and shows its tooltip, which the
		// first Escape would close; the stale-editor risk is with focus in
		// the new editor, so the caret goes there first.
		const second = await openJsonEditor(page, caseEditor);
		await second.content.click();
		await expect(second.list).toBeHidden();
		await expectNoTooltips(page);
		await page.keyboard.press("Escape");
		await expect(second.dialog).toBeHidden();

		const third = await openJsonEditor(page, caseEditor);
		await openVersionList(page, third);
		await escapeClosesOnlyTheList(page, third);

		await page.keyboard.press("Escape");
		await expect(third.dialog).toBeHidden();
	});
});
