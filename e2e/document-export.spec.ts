/**
 * Exporting a case as a PDF or Word report, in a real browser. Both files are
 * made in the page (by @react-pdf/renderer and docx) and saved through
 * file-saver; the exporters' unit tests run those libraries in Node, not in
 * the browser bundle. These tests download each file and read it back.
 *
 * Each test imports a case of its own, so the claim text it looks for is
 * fixed and no other test can change it, and deletes the case afterwards.
 */
import type { Locator, Page } from "@playwright/test";
import prisma from "@/lib/prisma";
import { test as authTest, expect } from "./helpers/auth";
import {
	countPdfPages,
	pdfBodyText,
	pdfInfoTitle,
	readDownload,
	readWordFile,
} from "./helpers/export-files";
import { CaseEditorPage } from "./pages/case-editor-page";

// The "é" makes the PDF writer store the title as UTF-16, and the parentheses
// are escaped in it, so the title check exercises the decoding as well.
const CASE_NAME = "Export journey café (report)";
const CLAIM_TEXT =
	"Every claim written in the case reaches the exported report";

// A nested (v1.0) case file: a goal, a strategy and one property claim. The
// import gives every element a new id, so the same file can be imported again.
const CASE_FILE = {
	version: "1.0",
	exportedAt: "2026-12-14T00:00:00.000Z",
	case: {
		name: CASE_NAME,
		description: "Imported by the document export browser test",
	},
	tree: {
		id: "3c0f5a1e-7b2d-4c8e-9f10-1a2b3c4d5e01",
		type: "GOAL",
		name: "G1",
		description: "The report export works in the browser",
		inSandbox: false,
		children: [
			{
				id: "3c0f5a1e-7b2d-4c8e-9f10-1a2b3c4d5e02",
				type: "STRATEGY",
				name: "S1",
				description: "Argue over each format the report exports to",
				inSandbox: false,
				children: [
					{
						id: "3c0f5a1e-7b2d-4c8e-9f10-1a2b3c4d5e03",
						type: "PROPERTY_CLAIM",
						name: "P1",
						description: CLAIM_TEXT,
						inSandbox: false,
						children: [],
					},
				],
			},
		],
	},
};

// Generous: the export lays out the diagram, captures it and renders the
// whole report in the page before the file is saved.
const EXPORT_TIMEOUT_MS = 45_000;
const PDF_END = /%%EOF(?:\r\n|\r|\n)?$/;
const PDF_FILENAME = /\.pdf$/;
const DOCX_FILENAME = /\.docx$/;
// The toast region's accessible name, "Notifications alt+T".
const NOTIFICATIONS = /^Notifications/;
// A word of the claim text; line wraps and hyphenation can split a longer run.
const CLAIM_WORD = "reaches";

type ReportFormat = "PDF" | "Word";

const test = authTest.extend<{ exportCaseId: string }>({
	exportCaseId: async ({ page }, use) => {
		const response = await page.request.post("/api/cases/import", {
			data: CASE_FILE,
		});
		if (!response.ok()) {
			throw new Error(
				`Importing the test case failed: ${response.status()} ${await response.text()}`
			);
		}
		const { id } = (await response.json()) as { id?: unknown };
		// An undefined id would make the cleanup's deleteMany match every case.
		if (typeof id !== "string" || id === "") {
			throw new Error("Importing the test case returned no case id");
		}
		await use(id);
		await prisma.assuranceCase.deleteMany({ where: { id } });
	},
});

/**
 * Opens the case, chooses `format` in the Export dialog's report section with
 * the default template and sections, downloads the report and waits for the
 * success toast. Returns the download and every page error raised from the
 * moment the format is chosen.
 */
async function downloadReport(
	page: Page,
	caseId: string,
	format: ReportFormat
) {
	await page.goto(`/case/${caseId}`);
	await expect(
		page.locator(".react-flow__node", { hasText: "P1" })
	).toBeVisible();

	await new CaseEditorPage(page).exportButton.click();
	const dialog = page.getByRole("dialog", { name: "Export Case", exact: true });
	await expect(dialog).toBeVisible();

	const pageErrors: string[] = [];
	page.on("pageerror", (error) => pageErrors.push(error.message));

	await dialog.getByRole("radio", { name: format, exact: true }).click();
	await expect(dialog.getByRole("combobox", { name: "Template" })).toHaveText(
		"Full Report"
	);
	const toasts = page.getByRole("region", { name: NOTIFICATIONS });
	const [download] = await Promise.all([
		downloadOrExportError(page, toasts),
		dialog
			.getByRole("button", { name: `Download ${format}`, exact: true })
			.click(),
	]);

	const success = toasts.locator("[data-sonner-toast]").filter({
		has: page.getByText("Export complete", { exact: true }),
	});
	await expect(success).toBeVisible();
	await expect(success).toContainText(`Document exported as ${format}`);
	return { download, pageErrors };
}

/**
 * Waits for the download, or fails with the description of the "Export failed"
 * toast if that appears first, so a failed export is not seen only as a
 * download timeout.
 */
async function downloadOrExportError(page: Page, toasts: Locator) {
	const failure = toasts.locator("[data-sonner-toast]").filter({
		has: page.getByText("Export failed", { exact: true }),
	});
	const outcome = await Promise.race([
		page.waitForEvent("download", { timeout: EXPORT_TIMEOUT_MS }),
		failure
			.waitFor({ timeout: EXPORT_TIMEOUT_MS })
			.then(() => failure.locator("[data-description]").innerText()),
	]);
	if (typeof outcome === "string") {
		throw new Error(`The export failed: ${outcome}`);
	}
	return outcome;
}

test.describe("Document export", () => {
	test.setTimeout(90_000);

	test("the PDF report downloads as a whole PDF titled with the case name", async ({
		page,
		exportCaseId,
	}) => {
		const { download, pageErrors } = await downloadReport(
			page,
			exportCaseId,
			"PDF"
		);
		expect(download.suggestedFilename()).toMatch(PDF_FILENAME);

		const pdf = (await readDownload(download)).toString("latin1");
		expect(pdf.slice(0, 5)).toBe("%PDF-");
		expect(pdf.slice(-16)).toMatch(PDF_END);
		expect(countPdfPages(pdf)).toBeGreaterThan(0);
		expect(pdfInfoTitle(pdf)).toBe(CASE_NAME);
		expect(pdfBodyText(pdf)).toContain(CLAIM_WORD);
		expect(pageErrors).toEqual([]);
	});

	test("the Word report downloads holding the case name and its claim text", async ({
		page,
		exportCaseId,
	}) => {
		const { download, pageErrors } = await downloadReport(
			page,
			exportCaseId,
			"Word"
		);
		expect(download.suggestedFilename()).toMatch(DOCX_FILENAME);

		const word = await readWordFile(await readDownload(download));
		expect(word.title).toBe(CASE_NAME);
		expect(word.text).toContain(CASE_NAME);
		expect(word.text).toContain(CLAIM_TEXT);
		expect(pageErrors).toEqual([]);
	});
});
