import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

/**
 * The build workflow holds two path lists: one starts the workflow on a push,
 * the other decides whether a pull request runs the tests and the image build.
 * A file in neither list skips those checks.
 */

interface Workflow {
	jobs: {
		changes: {
			steps: { id?: string; with?: { filters?: string } }[];
		};
	};
	on: { push: { paths: string[] } };
}

const workflow = parse(
	readFileSync(
		path.resolve(process.cwd(), ".github/workflows/build.yaml"),
		"utf8"
	)
) as Workflow;

const pushPaths = workflow.on.push.paths;

const filterStep = workflow.jobs.changes.steps.find(
	(step) => step.id === "filter"
);
const pullRequestPaths = (
	parse(filterStep?.with?.filters ?? "") as { code: string[] }
).code;

const SOURCE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
/** Written by Next.js and ignored by Git. */
const GENERATED = ["next-env.d.ts"];

const topLevelSourceFiles = readdirSync(process.cwd(), { withFileTypes: true })
	.filter((entry) => entry.isFile() && SOURCE_FILE.test(entry.name))
	.map((entry) => entry.name)
	.filter((name) => !GENERATED.includes(name));

/** A top-level file name matches only a pattern with no folder in it. */
function matches(pattern: string, fileName: string): boolean {
	const source = pattern
		.split("*")
		.map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
		.join("[^/]*");
	return new RegExp(`^${source}$`).test(fileName);
}

describe("build workflow path lists", () => {
	it("uses the same list for a push and for a pull request", () => {
		expect(pullRequestPaths).toEqual(pushPaths);
	});

	it("matches every top-level source file", () => {
		expect(topLevelSourceFiles).toContain("proxy.ts");

		const unmatched = topLevelSourceFiles.filter(
			(name) => !pushPaths.some((pattern) => matches(pattern, name))
		);

		expect(unmatched).toEqual([]);
	});
});
