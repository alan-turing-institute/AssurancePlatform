import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BrowserContext } from "@playwright/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHECK_CATEGORIES, checkPage, parseOnly } from "../check-pages";
import { discoverAllPaths, listDocsPaths } from "../check-pages-routes";

const CONTENT_DIR = path.resolve(import.meta.dirname, "..", "..", "content");
const PAGE_FILE_RE = /\.mdx?$/;
const NO_PAGES_RE = /no documentation pages found/;

describe("documentation addresses", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("lists one address for each published file under content/", async () => {
		// With no database address, discovery connects to nothing.
		vi.stubEnv("DATABASE_URL", undefined);
		const published = fs
			.readdirSync(CONTENT_DIR, { recursive: true, encoding: "utf8" })
			.filter((file) => PAGE_FILE_RE.test(file))
			.filter((file) => !file.split(path.sep).some((s) => s.startsWith("_")));
		const { toCheck } = await discoverAllPaths();
		const docs = toCheck.filter((p) => p === "/docs" || p.startsWith("/docs/"));

		expect(docs).toHaveLength(published.length);
		expect(new Set(docs).size).toBe(docs.length);
		expect(docs).toEqual(
			expect.arrayContaining([
				"/docs",
				"/docs/curriculum/tea-trainee/01-first-sip/exploration",
				"/docs/technical-guide/ci-cd-pipeline/changelog",
			])
		);
		expect(docs.filter((p) => p.includes("/_"))).toEqual([]);
	});

	describe("from a content folder", () => {
		let dir: string;

		beforeEach(() => {
			dir = fs.mkdtempSync(path.join(os.tmpdir(), "docs-paths-test-"));
		});

		afterEach(() => {
			fs.rmSync(dir, { recursive: true, force: true });
		});

		it("drops extensions and index, follows file links and skips drafts", () => {
			fs.mkdirSync(path.join(dir, "guide"));
			fs.mkdirSync(path.join(dir, "_drafts"));
			for (const file of [
				"index.mdx",
				"guide/index.md",
				"guide/setup.mdx",
				"guide/_notes.md",
				"guide/meta.json",
				"_drafts/new.md",
			]) {
				fs.writeFileSync(path.join(dir, file), "");
			}
			fs.symlinkSync(
				path.join(dir, "guide", "setup.mdx"),
				path.join(dir, "guide", "linked.md")
			);
			expect(listDocsPaths(dir)).toEqual([
				"/docs",
				"/docs/guide",
				"/docs/guide/linked",
				"/docs/guide/setup",
			]);
		});

		it("throws when there are no pages", () => {
			expect(() => listDocsPaths(dir)).toThrow(NO_PAGES_RE);
		});
	});
});

/** A page whose document is jsdom's own, holding the given body. */
function fakeContext(bodyHtml: string): BrowserContext {
	document.body.innerHTML = bodyHtml;
	const page = {
		on: () => undefined,
		goto: () => Promise.resolve({ status: () => 200 }),
		url: () => "",
		waitForTimeout: () => Promise.resolve(),
		addScriptTag: () => Promise.resolve(),
		evaluate: (fn: () => unknown) => Promise.resolve(fn()),
		close: () => Promise.resolve(),
	};
	return { newPage: () => Promise.resolve(page) } as unknown as BrowserContext;
}

describe("checkPage on documentation content", () => {
	const original = HTMLElement.prototype.checkVisibility;

	beforeEach(() => {
		// jsdom lays nothing out, so the `hidden` attribute stands in here.
		HTMLElement.prototype.checkVisibility = function () {
			return !this.closest("[hidden]");
		};
		(window as unknown as { axe: unknown }).axe = {
			run: () => Promise.resolve({ violations: [] }),
		};
	});

	afterEach(() => {
		HTMLElement.prototype.checkVisibility = original;
		document.body.innerHTML = "";
	});

	const check = (bodyHtml: string, address = "/docs/a") =>
		checkPage(fakeContext(bodyHtml), address, 0.1, {}, "/docs");

	it("passes a docs page with a heading and text", async () => {
		const result = await check('<h1>Title</h1><div class="prose">Text</div>');
		expect(result.failReasons).toEqual([]);
	});

	it("fails a docs page with an empty body", async () => {
		const result = await check('<h1>Title</h1><div class="prose"> </div>');
		expect(result.failReasons).toEqual(["docs content: no text in .prose"]);
	});

	it("fails a docs page whose heading is not visible", async () => {
		const result = await check(
			'<h1 hidden>Title</h1><div class="prose">Text</div>',
			"/docs"
		);
		expect(result.failReasons).toEqual(["docs content: no visible h1"]);
	});

	it("ignores the rule on other pages", async () => {
		const result = await check("<div></div>", "/docsearch");
		expect(result.failReasons).toEqual([]);
	});

	it("can be chosen with --only", () => {
		expect(CHECK_CATEGORIES).toContain("content");
		expect(parseOnly("content")).toEqual(new Set(["content"]));
	});
});
