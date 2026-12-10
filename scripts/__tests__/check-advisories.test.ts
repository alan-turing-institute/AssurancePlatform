import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	AdvisoryCheckError,
	type BaselineEntry,
	evaluate,
	parseAuditOutput,
	parseBaseline,
	run,
	usableAuditOutput,
} from "../check-advisories";

const TODAY = "2026-11-15";

function entry(overrides: Partial<BaselineEntry> = {}): BaselineEntry {
	return {
		ghsa: "GHSA-aaaa-aaaa-aaaa",
		package: "left-pad",
		severity: "high",
		scope: "dev",
		reason: "development-only copy",
		owner: "maintainers",
		expires: "2027-01-31",
		...overrides,
	};
}

function auditJson(
	list: { ghsa: string; severity: string; name?: string }[]
): string {
	const report: Record<string, unknown[]> = {};
	list.forEach((item, index) => {
		const name = item.name ?? "left-pad";
		report[name] ??= [];
		report[name].push({
			id: 1_000_000 + index,
			url: `https://github.com/advisories/${item.ghsa}`,
			title: "An advisory",
			severity: item.severity,
			vulnerable_versions: "<2.0.0",
			cwe: [],
			cvss: { score: 0, vectorString: null },
		});
	});
	return JSON.stringify(report);
}

// A trimmed copy of what `bun audit --json` printed for this repository:
// advisories keyed by package name, the GHSA id only in `url`.
const CAPTURED_BUN_REPORT = JSON.stringify({
	"cross-spawn": [
		{
			id: 1_250_823,
			url: "https://github.com/advisories/GHSA-ghv9-86vm-4v8m",
			title:
				"cross-spawn: Command injection on Windows when spawning batch files",
			severity: "critical",
			vulnerable_versions: ">=7.0.0 <7.1.0",
			cwe: ["CWE-78"],
			cvss: { score: 0, vectorString: null },
		},
		{
			id: 1_251_581,
			url: "https://github.com/advisories/GHSA-w3gc-668g-rf8f",
			title: "cross-spawn: Command injection on Windows",
			severity: "high",
			vulnerable_versions: ">=7.0.0 <7.1.1",
			cwe: ["CWE-78"],
			cvss: {
				score: 8.1,
				vectorString: "CVSS:3.1/AV:N/AC:H/PR:N/UI:N/S:U/C:H/I:H/A:H",
			},
		},
	],
	"@vitest/mocker": [
		{
			id: 1_242_767,
			url: "https://github.com/advisories/GHSA-qxg6-89mg-rqv8",
			title:
				"Vitest: Code injection via unauthenticated manual mock registration",
			severity: "moderate",
			vulnerable_versions: ">=2.1.0-beta.7 <4.1.12",
			cwe: ["CWE-94"],
			cvss: {
				score: 4.7,
				vectorString: "CVSS:3.1/AV:N/AC:H/PR:N/UI:R/S:C/C:L/I:L/A:N",
			},
		},
	],
});

describe("check-advisories", () => {
	it("fails on a new high advisory that is not in the baseline", () => {
		const advisories = parseAuditOutput(
			auditJson([{ ghsa: "GHSA-new1-new1-new1", severity: "high" }])
		);
		const { failures } = evaluate(advisories, [], [], TODAY);
		expect(failures).toHaveLength(1);
		expect(failures[0]).toContain("GHSA-new1-new1-new1");
	});

	it("passes a high advisory that the baseline approves", () => {
		const advisories = parseAuditOutput(
			auditJson([{ ghsa: "GHSA-aaaa-aaaa-aaaa", severity: "high" }])
		);
		expect(evaluate(advisories, [], [entry()], TODAY).failures).toEqual([]);
	});

	it("fails when the baseline entry has expired", () => {
		const advisories = parseAuditOutput(
			auditJson([{ ghsa: "GHSA-aaaa-aaaa-aaaa", severity: "high" }])
		);
		const { failures } = evaluate(
			advisories,
			[],
			[entry({ expires: "2026-11-14" })],
			TODAY
		);
		expect(failures).toHaveLength(1);
		expect(failures[0]).toContain("expired");
	});

	it("passes a moderate advisory that is not in the baseline", () => {
		const advisories = parseAuditOutput(
			auditJson([{ ghsa: "GHSA-mod1-mod1-mod1", severity: "moderate" }])
		);
		expect(advisories).toEqual([]);
		expect(evaluate(advisories, [], [], TODAY).failures).toEqual([]);
	});

	it("fails closed on empty or malformed output", () => {
		expect(() => parseAuditOutput("")).toThrow(AdvisoryCheckError);
		expect(() => parseAuditOutput("not json")).toThrow(AdvisoryCheckError);
		expect(() => parseAuditOutput("[]")).toThrow("not an object");
	});

	it("reads a report of no findings as no advisories", () => {
		expect(parseAuditOutput("{}")).toEqual([]);
	});

	it("reads the advisory id, package and severity from a captured Bun report", () => {
		expect(parseAuditOutput(CAPTURED_BUN_REPORT)).toEqual([
			{
				ghsa: "GHSA-ghv9-86vm-4v8m",
				package: "cross-spawn",
				severity: "critical",
			},
			{
				ghsa: "GHSA-w3gc-668g-rf8f",
				package: "cross-spawn",
				severity: "high",
			},
		]);
	});

	it("rejects a malformed advisory entry and an entry without an id or severity", () => {
		expect(() => parseAuditOutput('{"left-pad":1}')).toThrow("malformed entry");
		expect(() => parseAuditOutput('{"left-pad":[1]}')).toThrow(
			"malformed entry"
		);
		expect(() =>
			parseAuditOutput('{"left-pad":[{"severity":"high","id":1}]}')
		).toThrow("without an id, severity or package");
		expect(() =>
			parseAuditOutput(
				'{"left-pad":[{"severity":"high","url":"https://example.com/x"}]}'
			)
		).toThrow("without an id, severity or package");
	});

	it("refuses an error object, the old report shape and an entry without a severity", () => {
		expect(() => parseAuditOutput('{"error":"rate limited"}')).toThrow(
			"malformed entry"
		);
		expect(() => parseAuditOutput('{"advisories":{}}')).toThrow(
			"malformed entry"
		);
		expect(() =>
			parseAuditOutput(
				'{"left-pad":[{"url":"https://github.com/advisories/GHSA-aaaa-aaaa-aaaa"}]}'
			)
		).toThrow("without an id, severity or package");
	});

	it("refuses a low or moderate entry whose url has no GitHub advisory id", () => {
		for (const severity of ["low", "moderate"]) {
			expect(() =>
				parseAuditOutput(
					`{"left-pad":[{"severity":"${severity}","url":"https://example.com/x"}]}`
				)
			).toThrow("without an id, severity or package");
		}
	});

	it("refuses an uppercase or unknown severity word", () => {
		for (const severity of ["HIGH", "Critical", "severe"]) {
			expect(() =>
				parseAuditOutput(auditJson([{ ghsa: "GHSA-aaaa-aaaa-aaaa", severity }]))
			).toThrow("unknown severity");
		}
		expect(() =>
			parseAuditOutput(
				auditJson([{ ghsa: "GHSA-aaaa-aaaa-aaaa", severity: "moderate" }])
			)
		).not.toThrow();
	});

	it("gives one entry, at the higher severity, for one advisory under two packages", () => {
		const text = auditJson([
			{ ghsa: "GHSA-aaaa-aaaa-aaaa", severity: "high", name: "a" },
			{ ghsa: "GHSA-aaaa-aaaa-aaaa", severity: "critical", name: "b" },
		]);
		expect(parseAuditOutput(text)).toEqual([
			{ ghsa: "GHSA-aaaa-aaaa-aaaa", package: "b", severity: "critical" },
		]);
	});

	it("refuses a non-zero exit with no entries and keeps a non-zero exit with entries", () => {
		for (const empty of ["{}", '{"left-pad":[]}', "", "not json"]) {
			expect(() => usableAuditOutput(1, empty)).toThrow(AdvisoryCheckError);
		}
		expect(() => usableAuditOutput(null, "{}")).toThrow("signal");
		expect(usableAuditOutput(0, "{}")).toBe("{}");
		const found = auditJson([
			{ ghsa: "GHSA-aaaa-aaaa-aaaa", severity: "high" },
		]);
		expect(usableAuditOutput(1, found)).toBe(found);
	});

	it("fails when a development-only entry meets the same advisory in production", () => {
		const reported = parseAuditOutput(
			auditJson([{ ghsa: "GHSA-aaaa-aaaa-aaaa", severity: "high" }])
		);
		const { failures } = evaluate(reported, reported, [entry()], TODAY);
		expect(failures).toHaveLength(1);
		expect(failures[0]).toContain("production audit");
	});

	it("passes a production advisory that has a production entry", () => {
		const reported = parseAuditOutput(
			auditJson([{ ghsa: "GHSA-aaaa-aaaa-aaaa", severity: "high" }])
		);
		const { failures } = evaluate(
			reported,
			reported,
			[entry({ scope: "prod" })],
			TODAY
		);
		expect(failures).toEqual([]);
	});

	it("fails when the reported severity is above the baselined one", () => {
		const reported = parseAuditOutput(
			auditJson([{ ghsa: "GHSA-aaaa-aaaa-aaaa", severity: "critical" }])
		);
		const { failures } = evaluate(reported, [], [entry()], TODAY);
		expect(failures).toHaveLength(1);
		expect(failures[0]).toContain("re-accepted");
	});

	it("warns, without failing, on a baseline entry the audit no longer reports", () => {
		const { failures, warnings } = evaluate([], [], [entry()], TODAY);
		expect(failures).toEqual([]);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain("GHSA-aaaa-aaaa-aaaa");
	});
});

describe("the baseline file", () => {
	it("accepts a complete entry and rejects a missing reason, a bad scope or a bad date", () => {
		expect(parseBaseline(JSON.stringify([entry()]))).toHaveLength(1);
		expect(() =>
			parseBaseline(JSON.stringify([entry({ reason: " " })]))
		).toThrow(AdvisoryCheckError);
		expect(() =>
			parseBaseline(JSON.stringify([{ ...entry(), scope: "both" }]))
		).toThrow(AdvisoryCheckError);
		expect(() =>
			parseBaseline(JSON.stringify([entry({ expires: "next year" })]))
		).toThrow(AdvisoryCheckError);
		expect(() => parseBaseline("{}")).toThrow(AdvisoryCheckError);
		expect(() => parseBaseline("[1]")).toThrow(AdvisoryCheckError);
		expect(() => parseBaseline("nope")).toThrow(AdvisoryCheckError);
	});
});

describe("running the check", () => {
	const dirs: string[] = [];
	afterEach(() => {
		vi.restoreAllMocks();
		for (const dir of dirs.splice(0)) {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	function baselineFile(entries: BaselineEntry[]): string {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "advisories-"));
		dirs.push(dir);
		const file = path.join(dir, "baseline.json");
		fs.writeFileSync(file, JSON.stringify(entries));
		return file;
	}

	it("exits 0 for a baselined advisory and 1 for an unlisted one", () => {
		vi.spyOn(console, "log").mockImplementation(() => undefined);
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const file = baselineFile([entry()]);
		const known = (productionOnly: boolean) =>
			productionOnly
				? auditJson([])
				: auditJson([{ ghsa: "GHSA-aaaa-aaaa-aaaa", severity: "high" }]);
		const unknown = () =>
			auditJson([{ ghsa: "GHSA-zzzz-zzzz-zzzz", severity: "critical" }]);
		expect(run(["--baseline", file], known, TODAY)).toBe(0);
		expect(run(["--baseline", file], unknown, TODAY)).toBe(1);
	});

	it("exits 1 when the audit output is unusable or the baseline path is missing", () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const file = baselineFile([]);
		expect(run(["--baseline", file], () => "", TODAY)).toBe(1);
		expect(run(["--baseline"], () => auditJson([]), TODAY)).toBe(1);
	});

	it("exits 1 when only the production audit returns unusable output", () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const file = baselineFile([]);
		const readAudit = (productionOnly: boolean) =>
			productionOnly ? '{"error":"rate limited"}' : auditJson([]);
		expect(run(["--baseline", file], readAudit, TODAY)).toBe(1);
	});

	it("warns about a stale baseline entry and still exits 0", () => {
		vi.spyOn(console, "log").mockImplementation(() => undefined);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const file = baselineFile([entry()]);
		expect(run(["--baseline", file], () => auditJson([]), TODAY)).toBe(0);
		expect(warn).toHaveBeenCalledTimes(1);
	});
});
