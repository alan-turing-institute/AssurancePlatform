import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findLinks, readContentLinks, run } from "../check-technique-links";

const SITE = "https://alan-turing-institute.github.io/tea-techniques";

const folders: string[] = [];

afterEach(() => {
	for (const folder of folders.splice(0)) {
		fs.rmSync(folder, { recursive: true, force: true });
	}
});

function contentFolder(files: Record<string, string>): string {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "technique-links-"));
	folders.push(root);
	for (const [name, text] of Object.entries(files)) {
		const target = path.join(root, name);
		fs.mkdirSync(path.dirname(target), { recursive: true });
		fs.writeFileSync(target, text);
	}
	return root;
}

/** Answers from a table; an Error entry is thrown, as a request that fails. */
async function check(root: string, answers: Record<string, number | Error>) {
	const asked: string[] = [];
	const lines: string[] = [];
	const code = await run({
		contentDir: root,
		ask: (url) => {
			asked.push(url);
			const answer = answers[url.slice(SITE.length)] ?? 200;
			return answer instanceof Error
				? Promise.reject(answer)
				: Promise.resolve(answer);
		},
		log: (line) => lines.push(line),
	});
	return { code, asked, output: lines.join("\n") };
}

describe("finding technique links", () => {
	it("returns each link with its line number", () => {
		const text = [
			"# Heading",
			`- [One](${SITE}/techniques/one/) - first`,
			"- [Elsewhere](https://example.org/tea-techniques/)",
			`See <a href="${SITE}/categories/">categories</a> and ${SITE}.`,
		].join("\n");

		expect(findLinks("page.mdx", text)).toEqual([
			{ file: "page.mdx", line: 2, url: `${SITE}/techniques/one/` },
			{ file: "page.mdx", line: 4, url: `${SITE}/categories/` },
			{ file: "page.mdx", line: 4, url: SITE },
		]);
	});

	it("reads .md and .mdx files and skips names starting with an underscore", () => {
		const root = contentFolder({
			"a.md": `${SITE}/techniques/a/`,
			"deep/b.mdx": `${SITE}/techniques/b/`,
			"deep/_TEMPLATE.md": `${SITE}/techniques/technique-slug/`,
			"c.json": `${SITE}/techniques/c/`,
		});

		expect(readContentLinks(root).map((link) => link.url)).toEqual([
			`${SITE}/techniques/a/`,
			`${SITE}/techniques/b/`,
		]);
	});
});

describe("checking technique links", () => {
	it("passes when every page is found, asking for each one once", async () => {
		const root = contentFolder({
			"a.md": `${SITE}/techniques/a/\n${SITE}/techniques/a/#section`,
		});

		const result = await check(root, {});

		expect(result.code).toBe(0);
		expect(result.asked).toEqual([`${SITE}/techniques/a/`]);
		expect(result.output).toContain("1 found, 0 gone, 0 with no answer");
	});

	it.each([
		404, 410,
	])("fails on %i and names the file and line", async (status) => {
		const root = contentFolder({
			"a.md": `text\n${SITE}/techniques/gone/\n${SITE}/techniques/kept/`,
		});

		const result = await check(root, { "/techniques/gone/": status });

		expect(result.code).toBe(1);
		expect(result.output).toContain(`a.md:2 ${SITE}/techniques/gone/`);
		expect(result.output).not.toContain("a.md:3");
	});

	it.each([
		["a timeout", new DOMException("timed out", "TimeoutError")],
		["a 503", 503],
	])("warns and passes on %s, after one retry", async (_label, answer) => {
		const root = contentFolder({
			"a.md": `${SITE}/techniques/slow/\n${SITE}/techniques/kept/`,
		});

		const result = await check(root, { "/techniques/slow/": answer });

		expect(result.code).toBe(0);
		expect(result.output).toContain("Warning: no answer for a.md:1");
		expect(result.asked).toEqual([
			`${SITE}/techniques/slow/`,
			`${SITE}/techniques/slow/`,
			`${SITE}/techniques/kept/`,
		]);
	});

	it("fails when no link gets an answer", async () => {
		const root = contentFolder({ "a.md": `${SITE}/techniques/a/` });

		const result = await check(root, { "/techniques/a/": 503 });

		expect(result.code).toBe(1);
		expect(result.output).toContain("0 found, 0 gone, 1 with no answer");
	});

	it("fails when there is no link to check", async () => {
		const root = contentFolder({ "a.md": "no links here" });

		const result = await check(root, {});

		expect(result.code).toBe(1);
		expect(result.output).toContain("0 found");
	});
});
