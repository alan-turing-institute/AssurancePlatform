import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	AdvisoryCheckError,
	evaluate,
	parseAuditOutput,
	parseBaseline,
	run,
	usableAuditOutput,
} from "../check-advisories";

// One entry as `bun audit --json` printed it for this repository's lock file.
const HANDLEBARS_CRITICAL = {
	id: 1_242_173,
	url: "https://github.com/advisories/GHSA-p8wg-vrv2-v86f",
	title: "Handlebars: JavaScript Injection via Own Property Check Bypass",
	severity: "critical",
	vulnerable_versions: ">=3.0.0 <=4.7.9",
	cwe: ["CWE-184", "CWE-1289"],
	cvss: { score: 0, vectorString: null },
};

const TODAY = "2026-12-10";

function handlebarsReport(entry: object = HANDLEBARS_CRITICAL): string {
	return JSON.stringify({ handlebars: [entry] });
}

function withField(key: string, value: unknown): object {
	return { ...HANDLEBARS_CRITICAL, [key]: value };
}

function acceptance(scope: "prod" | "dev") {
	return {
		ghsa: "GHSA-p8wg-vrv2-v86f",
		package: "handlebars",
		severity: "critical",
		scope,
		reason: "accepted for the test",
		owner: "maintainers",
		expires: "2027-01-31",
	};
}

describe("failing closed on an untrustworthy report", () => {
	it.each([
		["null", "null"],
		["a number", "42"],
		["a string", '"ok"'],
	])("refuses a report that is %s", (_label, text) => {
		expect(() => parseAuditOutput(text)).toThrow(AdvisoryCheckError);
	});

	it.each([
		[
			"a GHSA id that is not at the end of its url",
			withField(
				"url",
				"https://github.com/advisories/GHSA-p8wg-vrv2-v86f/dependabot"
			),
		],
		["a numeric severity", withField("severity", 9)],
	])("refuses an entry with %s", (_label, entry) => {
		expect(() => parseAuditOutput(handlebarsReport(entry))).toThrow(
			AdvisoryCheckError
		);
	});

	it.each([
		"High",
		"CRITICAL",
		" high",
		"critical ",
		"",
	])("refuses the severity word %j", (severity) => {
		expect(() =>
			parseAuditOutput(handlebarsReport(withField("severity", severity)))
		).toThrow(AdvisoryCheckError);
	});

	it("refuses a non-zero exit whose report is a list of lists", () => {
		expect(() => usableAuditOutput(1, "[[{}]]")).toThrow(AdvisoryCheckError);
	});
});

describe("the baseline rules", () => {
	it("accepts an entry on the day it expires and fails it the day after", () => {
		const baseline = parseBaseline(JSON.stringify([acceptance("dev")]));
		const found = parseAuditOutput(handlebarsReport());
		expect(evaluate(found, [], baseline, "2027-01-31").failures).toEqual([]);
		expect(evaluate(found, [], baseline, "2027-02-01").failures).toHaveLength(
			1
		);
	});

	it.each([
		["a scope written with a capital", { scope: "Prod" }],
		["an expiry without zero padding", { expires: "2027-1-31" }],
		["a numeric severity", { severity: 3 }],
	])("refuses a baseline entry with %s", (_label, override) => {
		const entry = { ...acceptance("prod"), ...override };
		expect(() => parseBaseline(JSON.stringify([entry]))).toThrow(
			AdvisoryCheckError
		);
	});

	it("takes the higher severity when the two audits disagree about one advisory", () => {
		const fromAll = parseAuditOutput(
			handlebarsReport(withField("severity", "high"))
		);
		const fromProduction = parseAuditOutput(handlebarsReport());
		const acceptedAsHigh = { ...acceptance("prod"), severity: "high" };
		const { failures } = evaluate(
			fromAll,
			fromProduction,
			[acceptedAsHigh],
			TODAY
		);
		expect(failures).toHaveLength(1);
		expect(failures[0]).toContain("re-accepted");
	});
});

describe("running both audits", () => {
	let directory: string;
	let baselinePath: string;

	beforeEach(() => {
		directory = fs.mkdtempSync(path.join(os.tmpdir(), "advisories-"));
		baselinePath = path.join(directory, "baseline.json");
		fs.writeFileSync(baselinePath, JSON.stringify([acceptance("dev")]));
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		vi.spyOn(console, "log").mockImplementation(() => undefined);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		fs.rmSync(directory, { recursive: true, force: true });
	});

	function check(all: () => string, production: () => string): number {
		return run(
			["--baseline", baselinePath],
			(productionOnly) => (productionOnly ? production() : all()),
			TODAY
		);
	}

	const failedAudit = () => usableAuditOutput(1, "{}");
	const covered = () => handlebarsReport();
	const clean = () => "{}";

	it("fails when the production audit fails and the full audit succeeds", () => {
		expect(check(covered, failedAudit)).toBe(1);
	});

	it("fails when the full audit fails and the production audit succeeds", () => {
		expect(check(failedAudit, clean)).toBe(1);
	});

	it("fails when only the production audit reports an advisory that a development entry covers", () => {
		expect(check(clean, covered)).toBe(1);
	});

	it("fails when the audit reader throws something other than its own error", () => {
		const broken = () => {
			throw new TypeError("spawn failed");
		};
		expect(check(covered, broken)).toBe(1);
	});
});
