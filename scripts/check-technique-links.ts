#!/usr/bin/env -S bun x --no-install tsx
/**
 * check-technique-links.ts — ask for every TEA Techniques page that the content
 * links to, and fail when one no longer exists.
 *
 * Usage:
 *   bun x --no-install tsx scripts/check-technique-links.ts
 *
 * Reads every .md and .mdx file under content/, except those whose name starts
 * with an underscore, and requests each linked page once, in turn, with a
 * ten-second limit and one retry. A 404 or 410 is a failure, printed with the
 * file, line and link. Any other unsuccessful answer is a warning, because it
 * says nothing about whether the page exists. A run in which no link could be
 * checked is a failure.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CONTENT = path.join(__dirname, "..", "content");
const SITE_LINK =
	/https:\/\/alan-turing-institute\.github\.io\/tea-techniques(?![\w-])[^\s<>"'`()[\]{}|]*/g;
const TRAILING_PUNCTUATION = /[.,;:!?*]+$/;
const CONTENT_FILE = /\.mdx?$/;
const GONE_STATUSES = new Set([404, 410]);
const TIME_LIMIT_MS = 10_000;
const ATTEMPTS = 2;

export interface Link {
	file: string;
	line: number;
	url: string;
}

/** Resolves with the HTTP status; rejects when no answer arrives. */
export type Ask = (url: string) => Promise<number>;

export interface RunOptions {
	ask: Ask;
	contentDir: string;
	log: (line: string) => void;
}

type Answer = "found" | "gone" | "no answer";

export function findLinks(file: string, text: string): Link[] {
	return text.split("\n").flatMap((content, index) =>
		[...content.matchAll(SITE_LINK)].map((match) => ({
			file,
			line: index + 1,
			url: match[0].replace(TRAILING_PUNCTUATION, ""),
		}))
	);
}

export function readContentLinks(contentDir: string): Link[] {
	return fs
		.readdirSync(contentDir, { recursive: true, encoding: "utf8" })
		.filter(
			(name) => CONTENT_FILE.test(name) && !path.basename(name).startsWith("_")
		)
		.sort()
		.flatMap((name) =>
			findLinks(name, fs.readFileSync(path.join(contentDir, name), "utf8"))
		);
}

async function answerFor(
	url: string,
	ask: Ask,
	attemptsLeft = ATTEMPTS
): Promise<Answer> {
	try {
		const status = await ask(url);
		if (status >= 200 && status < 300) {
			return "found";
		}
		if (GONE_STATUSES.has(status)) {
			return "gone";
		}
	} catch {
		// A network error or the time limit: the same as an unhelpful status.
	}
	return attemptsLeft > 1 ? answerFor(url, ask, attemptsLeft - 1) : "no answer";
}

/** Runs the check and returns the process exit code. */
export async function run({
	contentDir,
	ask,
	log,
}: RunOptions): Promise<number> {
	const byPage = new Map<string, Link[]>();
	for (const link of readContentLinks(contentDir)) {
		const page = link.url.split("#")[0] ?? link.url;
		byPage.set(page, [...(byPage.get(page) ?? []), link]);
	}

	const counts: Record<Answer, number> = {
		found: 0,
		gone: 0,
		"no answer": 0,
	};
	for (const [page, links] of byPage) {
		// One request at a time, to go easy on the site.
		const answer = await answerFor(page, ask);
		counts[answer] += 1;
		if (answer === "found") {
			continue;
		}
		const prefix = answer === "gone" ? "Gone:" : "Warning: no answer for";
		for (const link of links) {
			log(`${prefix} ${link.file}:${link.line} ${link.url}`);
		}
	}

	log(
		`Technique links: ${byPage.size} checked; ${counts.found} found, ` +
			`${counts.gone} gone, ${counts["no answer"]} with no answer.`
	);
	if (counts.found + counts.gone === 0) {
		log("No link could be checked.");
		return 1;
	}
	return counts.gone > 0 ? 1 : 0;
}

async function askSite(url: string): Promise<number> {
	const response = await fetch(url, {
		signal: AbortSignal.timeout(TIME_LIMIT_MS),
	});
	await response.body?.cancel();
	return response.status;
}

// Runs only when invoked directly, so a unit test can import the functions.
if (
	process.argv[1] !== undefined &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	run({
		contentDir: DEFAULT_CONTENT,
		ask: askSite,
		log: (line) => console.log(line),
	}).then((code) => {
		process.exitCode = code;
	});
}
