import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BrowserContext } from "@playwright/test";
import type { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	buildFailReasons,
	buildRouteRegex,
	checkPage,
	checkThrewResult,
	isSignedOutRoute,
	matchPlaceholders,
	matchRouteTemplate,
	type PageResult,
	parseArgs,
	parseOnly,
	reportResults,
	resolveBaselinePath,
	signInFailureMessage,
	summariseAxeViolations,
	violationKind,
} from "../check-pages";
import {
	type Baseline,
	compareToBaseline,
	describeRedirect,
	mergeBaseline,
	serialiseBaseline,
	writeBaselineFile,
} from "../check-pages-baseline";
import {
	discoverAllPaths,
	findPageFiles,
	resolveFilledPath,
	resolveParam,
	toRouteTemplate,
} from "../check-pages-routes";

const BASELINE_FILENAME_RE = /\.a11y-baseline\.json$/;
const NEW_A11Y_RULE_RE = /new accessibility rule/;
const SCAN_DID_NOT_RUN_RE = /accessibility scan did not run: .*scan broke/;
const REFUSING_RE = /refusing to write the baseline.*\/x/;
const NOT_LOADED_RE =
	/refusing to write the baseline.*did not load properly.*\/x/;
const NAVIGATION_FAILED_RE = /navigation failed: boom/;

// ============================================
// parseArgs
// ============================================

describe("parseArgs", () => {
	it("parses a base URL and explicit paths, applying defaults", () => {
		const args = parseArgs([
			"--base-url",
			"http://localhost:3000",
			"/discover",
		]);
		expect(args).toMatchObject({
			baseUrl: "http://localhost:3000",
			paths: ["/discover"],
			all: false,
			clsBudget: 0.1,
			noBaseline: false,
			writeBaseline: false,
		});
	});

	it("accepts --all in place of explicit paths", () => {
		const args = parseArgs(["--base-url", "http://localhost:3000", "--all"]);
		expect(args.all).toBe(true);
		expect(args.paths).toEqual([]);
	});

	it("parses --storage-state, --json, --cls-budget, --baseline, --no-baseline and --write-baseline", () => {
		const args = parseArgs([
			"--base-url",
			"http://localhost:3000",
			"--all",
			"--storage-state",
			"state.json",
			"--json",
			"out.json",
			"--cls-budget",
			"0.2",
			"--baseline",
			"custom-baseline.json",
			"--no-baseline",
			"--write-baseline",
		]);
		expect(args.storageState).toBe("state.json");
		expect(args.jsonOut).toBe("out.json");
		expect(args.clsBudget).toBe(0.2);
		expect(args.baselinePath).toBe("custom-baseline.json");
		expect(args.noBaseline).toBe(true);
		expect(args.writeBaseline).toBe(true);
	});

	it("throws when --base-url is missing", () => {
		expect(() => parseArgs(["/discover"])).toThrow("--base-url is required");
	});

	it("throws when neither --all nor a path is given", () => {
		expect(() => parseArgs(["--base-url", "http://localhost:3000"])).toThrow(
			"provide --all or at least one path"
		);
	});

	it("throws on an unknown flag", () => {
		expect(() =>
			parseArgs(["--base-url", "http://localhost:3000", "--bogus"])
		).toThrow("unknown flag: --bogus");
	});

	it("throws when --cls-budget is not a number", () => {
		expect(() =>
			parseArgs([
				"--base-url",
				"http://localhost:3000",
				"--all",
				"--cls-budget",
				"nope",
			])
		).toThrow("--cls-budget must be a number");
	});

	it("throws when a flag requiring a value is given none", () => {
		expect(() => parseArgs(["--base-url"])).toThrow(
			"--base-url requires a value"
		);
	});

	it("parses --only into a set of check categories", () => {
		const args = parseArgs([
			"--base-url",
			"http://localhost:3000",
			"--all",
			"--only",
			"status,errors,placeholders",
		]);
		expect(args.only).toEqual(new Set(["status", "errors", "placeholders"]));
	});

	it("parses --lower-cls, which is off by default", () => {
		const base = ["--base-url", "http://localhost:3000", "--all"];
		expect(parseArgs(base).lowerCls).toBe(false);
		expect(parseArgs([...base, "--lower-cls"]).lowerCls).toBe(true);
	});

	it("leaves --only undefined when not given", () => {
		const args = parseArgs(["--base-url", "http://localhost:3000", "--all"]);
		expect(args.only).toBeUndefined();
	});
});

// ============================================
// parseOnly
// ============================================

describe("parseOnly", () => {
	it("accepts every known category", () => {
		expect(parseOnly("status,errors,placeholders,a11y,cls")).toEqual(
			new Set(["status", "errors", "placeholders", "a11y", "cls"])
		);
	});

	it("trims whitespace around each entry", () => {
		expect(parseOnly("status, errors")).toEqual(new Set(["status", "errors"]));
	});

	it("throws on an unknown check name", () => {
		expect(() => parseOnly("status,bogus")).toThrow(
			'--only: unknown check "bogus"'
		);
	});
});

// ============================================
// toRouteTemplate
// ============================================

describe("toRouteTemplate", () => {
	const appDir = path.join(
		path.resolve(import.meta.dirname, ".."),
		"..",
		"app"
	);
	const file = (...rel: string[]) => path.join(appDir, ...rel);

	it("keeps a static route unchanged", () => {
		expect(toRouteTemplate(file("dashboard", "page.tsx"))).toEqual({
			template: "/dashboard",
			params: [],
		});
	});

	it("drops a route group from the URL", () => {
		expect(toRouteTemplate(file("(app)", "dashboard", "page.tsx"))).toEqual({
			template: "/dashboard",
			params: [],
		});
	});

	it("turns a dynamic segment into a named placeholder", () => {
		expect(toRouteTemplate(file("case", "[caseId]", "page.tsx"))).toEqual({
			template: "/case/{caseId}",
			params: ["caseId"],
		});
	});

	it("turns a catch-all segment into a named placeholder", () => {
		expect(toRouteTemplate(file("docs", "[...slug]", "page.tsx"))).toEqual({
			template: "/docs/{slug}",
			params: ["slug"],
		});
	});

	it("resolves an optional catch-all to its parent path", () => {
		expect(toRouteTemplate(file("docs", "[[...slug]]", "page.tsx"))).toEqual({
			template: "/docs",
			params: [],
			optionalCatchAll: true,
		});
	});

	it("resolves the app root to /", () => {
		expect(toRouteTemplate(file("page.tsx"))).toEqual({
			template: "/",
			params: [],
		});
	});
});

// ============================================
// matchRouteTemplate / buildRouteRegex
// ============================================

describe("buildRouteRegex / matchRouteTemplate", () => {
	it("matches a filled dynamic path back to its template", () => {
		const templates = ["/discover", "/discover/{slug}"];
		expect(matchRouteTemplate("/discover/my-case", templates)).toBe(
			"/discover/{slug}"
		);
	});

	it("prefers a static template over a same-shaped dynamic one", () => {
		const templates = ["/discover/{slug}", "/discover/new"];
		expect(matchRouteTemplate("/discover/new", templates)).toBe(
			"/discover/new"
		);
	});

	it("matches a nested docs page to the docs entry", () => {
		expect(
			matchRouteTemplate("/docs/a/b", ["/docs", "/discover"], ["/docs"])
		).toBe("/docs");
		expect(matchRouteTemplate("/docs", ["/docs"], ["/docs"])).toBe("/docs");
	});

	it("does not match a path that only starts with the catch-all prefix", () => {
		expect(matchRouteTemplate("/docsearch", ["/docs"], ["/docs"])).toBe(
			"/docsearch"
		);
	});

	it("falls back to the bare path when nothing matches", () => {
		expect(matchRouteTemplate("/nowhere", ["/discover"])).toBe("/nowhere");
	});

	it("does not let a dynamic segment cross a slash", () => {
		expect(buildRouteRegex("/case/{caseId}").test("/case/a/b")).toBe(false);
		expect(buildRouteRegex("/case/{caseId}").test("/case/abc")).toBe(true);
	});
});

// ============================================
// resolveParam
// ============================================

const NO_DATABASE_URL_RE = /DATABASE_URL/;
const NO_SEED_CASE_RE = /no seed case/;
const STORED_AS_HASHES_RE = /stored only as hashes/;
const NO_SEED_LOOKUP_RE = /no seed lookup defined/;
const CASE_ORDERED_BY_ELEMENTS_RE =
	/ORDER BY\s*\(SELECT COUNT\(\*\) FROM assurance_elements[^)]*\)\s*DESC/;
const ARCHIVED_EXCLUDED_RE = /archived_at IS NULL/;
const NOT_DELETED_RE = /ae\.deleted_at IS NULL/;

function fakeClient(rows: Record<string, unknown>[]): Client {
	return { query: async () => ({ rows }) } as unknown as Client;
}

describe("resolveParam", () => {
	it("reports a reason when no database client is available", async () => {
		const result = await resolveParam(null, "caseId");
		expect(result.value).toBeUndefined();
		expect(result.reason).toMatch(NO_DATABASE_URL_RE);
	});

	it("resolves caseId from the first row returned", async () => {
		const result = await resolveParam(fakeClient([{ id: "case-1" }]), "caseId");
		expect(result).toEqual({ value: "case-1" });
	});

	it("reports a reason when caseId has no seed row", async () => {
		const result = await resolveParam(fakeClient([]), "caseId");
		expect(result.value).toBeUndefined();
		expect(result.reason).toMatch(NO_SEED_CASE_RE);
	});

	it("resolves slug and id from their respective columns", async () => {
		await expect(
			resolveParam(fakeClient([{ slug: "s1" }]), "slug")
		).resolves.toEqual({ value: "s1" });
		await expect(
			resolveParam(fakeClient([{ id: "team-1" }]), "id")
		).resolves.toEqual({ value: "team-1" });
	});

	it("orders case candidates by element count", async () => {
		const queries: string[] = [];
		const client = {
			query: (text: string) => {
				queries.push(text);
				return Promise.resolve({ rows: [{ id: "case-1" }] });
			},
		} as unknown as Client;
		await resolveParam(client, "caseId");
		expect(queries[0]).toMatch(CASE_ORDERED_BY_ELEMENTS_RE);
		expect(queries[0]).toMatch(NOT_DELETED_RE);
	});

	it("skips archived copies for slug", async () => {
		const queries: string[] = [];
		const client = {
			query: (text: string) => {
				queries.push(text);
				return Promise.resolve({ rows: [{ slug: "s1" }] });
			},
		} as unknown as Client;
		await resolveParam(client, "slug");
		expect(queries[0]).toMatch(ARCHIVED_EXCLUDED_RE);
	});

	it("skips the invite token parameter, because only hashes are stored", async () => {
		const result = await resolveParam(
			fakeClient([{ invite_token_hash: "abc" }]),
			"token"
		);
		expect(result.value).toBeUndefined();
		expect(result.reason).toMatch(STORED_AS_HASHES_RE);
	});

	it("reports a reason for a parameter with no seed lookup defined", async () => {
		const result = await resolveParam(fakeClient([]), "somethingElse");
		expect(result.reason).toMatch(NO_SEED_LOOKUP_RE);
	});
});

// ============================================
// findPageFiles
// ============================================

describe("findPageFiles", () => {
	let dir: string;

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-pages-test-"));
	});

	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it("finds page.tsx and page.ts, recursing into subdirectories", () => {
		fs.mkdirSync(path.join(dir, "dashboard"));
		fs.writeFileSync(path.join(dir, "dashboard", "page.tsx"), "");
		fs.mkdirSync(path.join(dir, "docs"));
		fs.writeFileSync(path.join(dir, "docs", "page.ts"), "");
		const found = findPageFiles(dir);
		expect(found.sort()).toEqual(
			[
				path.join(dir, "dashboard", "page.tsx"),
				path.join(dir, "docs", "page.ts"),
			].sort()
		);
	});

	it("skips Next.js private folders and unrelated files", () => {
		fs.mkdirSync(path.join(dir, "_components"));
		fs.writeFileSync(path.join(dir, "_components", "page.tsx"), "");
		fs.mkdirSync(path.join(dir, "dashboard"));
		fs.writeFileSync(path.join(dir, "dashboard", "layout.tsx"), "");
		expect(findPageFiles(dir)).toEqual([]);
	});
});

// ============================================
// compareToBaseline
// ============================================

describe("compareToBaseline", () => {
	it("treats a route with no baseline entry as zero known violations", () => {
		const delta = compareToBaseline(
			{ violations: { "color-contrast": ["a", "b"] }, cls: 0.05 },
			undefined,
			0.1
		);
		expect(delta.newRules).toEqual(["color-contrast"]);
		expect(delta.increasedRules).toEqual([]);
		expect(delta.clsBudgetUsed).toBe(0.1);
		expect(delta.clsExceeded).toBe(false);
	});

	it("passes listed kinds, including when one has gone", () => {
		const delta = compareToBaseline(
			{ violations: { "color-contrast": ["a"] }, cls: 0 },
			{ violations: { "color-contrast": ["a", "b"] }, cls: 0 },
			0.1
		);
		expect(delta.newRules).toEqual([]);
		expect(delta.increasedRules).toEqual([]);
	});

	it("flags an unlisted kind even when the number of kinds is unchanged", () => {
		const delta = compareToBaseline(
			{ violations: { "color-contrast": ["a", "c"] }, cls: 0 },
			{ violations: { "color-contrast": ["a", "b"] }, cls: 0 },
			0.1
		);
		expect(delta.increasedRules).toEqual([
			{
				id: "color-contrast",
				baselineCount: 2,
				currentCount: 2,
				newKinds: ["c"],
			},
		]);
	});

	it("compares the number of kinds where the entry holds a number", () => {
		const entry = { violations: { "color-contrast": 2 }, cls: 0 };
		const within = compareToBaseline(
			{ violations: { "color-contrast": ["x", "y"] }, cls: 0 },
			entry,
			0.1
		);
		expect(within.increasedRules).toEqual([]);
		const over = compareToBaseline(
			{ violations: { "color-contrast": ["x", "y", "z"] }, cls: 0 },
			entry,
			0.1
		);
		expect(over.increasedRules).toEqual([
			{
				id: "color-contrast",
				baselineCount: 2,
				currentCount: 3,
				newKinds: [],
			},
		]);
	});

	it("flags a rule absent from the baseline even when other rules are known", () => {
		const delta = compareToBaseline(
			{ violations: { "color-contrast": ["a"], "image-alt": ["i"] }, cls: 0 },
			{ violations: { "color-contrast": ["a"] }, cls: 0 },
			0.1
		);
		expect(delta.newRules).toEqual(["image-alt"]);
	});

	it("allows CLS up to the baseline plus 0.02 over the plain budget", () => {
		const delta = compareToBaseline(
			{ violations: {}, cls: 0.14 },
			{ violations: {}, cls: 0.13 },
			0.1
		);
		expect(delta.clsBudgetUsed).toBeCloseTo(0.15);
		expect(delta.clsExceeded).toBe(false);
	});

	it("fails CLS once it exceeds the baseline plus 0.02", () => {
		const delta = compareToBaseline(
			{ violations: {}, cls: 0.16 },
			{ violations: {}, cls: 0.13 },
			0.1
		);
		expect(delta.clsExceeded).toBe(true);
	});
});

// ============================================
// serialiseBaseline
// ============================================

describe("serialiseBaseline", () => {
	it("sorts route keys and per-route rule keys", () => {
		const baseline: Baseline = {
			"/b": { violations: { z: ["n", "m"], a: 2 }, cls: 0 },
			"/a": { violations: {}, cls: 0.1 },
		};
		const serialised = serialiseBaseline(baseline);
		const routeOrder = [...serialised.matchAll(/"(\/[a-z]*)":/g)].map(
			(m) => m[1]
		);
		expect(routeOrder).toEqual(["/a", "/b"]);
		expect(serialised.indexOf('"a"')).toBeLessThan(serialised.indexOf('"z"'));
		expect(serialised.indexOf('"m"')).toBeLessThan(serialised.indexOf('"n"'));
		expect(serialised.endsWith("\n")).toBe(true);
	});
});

// ============================================
// describeRedirect
// ============================================

describe("describeRedirect", () => {
	it("reports no redirect when the final URL matches the requested path", () => {
		expect(
			describeRedirect("/dashboard", "http://localhost:3000/dashboard")
		).toEqual({ redirectedTo: null, failReason: null });
	});

	it("fails a signed-in check that lands on the sign-in page", () => {
		const result = describeRedirect(
			"/dashboard",
			"http://localhost:3000/login?callbackUrl=%2Fdashboard"
		);
		expect(result.failReason).toBe("redirected to sign-in");
		expect(result.redirectedTo).toBe("/login?callbackUrl=%2Fdashboard");
	});

	it("a requested /login that stays on /login is not a sign-in redirect", () => {
		expect(describeRedirect("/login", "http://localhost:3000/login")).toEqual({
			redirectedTo: null,
			failReason: null,
		});
	});

	it("reports a non-sign-in redirect without failing", () => {
		const result = describeRedirect(
			"/old-path",
			"http://localhost:3000/new-path"
		);
		expect(result).toEqual({ redirectedTo: "/new-path", failReason: null });
	});

	it("returns nulls when there is no final URL", () => {
		expect(describeRedirect("/dashboard", null)).toEqual({
			redirectedTo: null,
			failReason: null,
		});
	});
});

// ============================================
// matchPlaceholders
// ============================================

describe("matchPlaceholders", () => {
	it("matches a whole-word alphanumeric pattern", () => {
		expect(matchPlaceholders("this is a TODO for later")).toEqual(["TODO"]);
	});

	it("does not match a whole-word pattern inside a larger word", () => {
		expect(matchPlaceholders("TODOLIST")).toEqual([]);
	});

	it("matches a non-alphanumeric pattern as a literal substring", () => {
		expect(matchPlaceholders("value: [object Object] here")).toEqual([
			"[object Object]",
		]);
	});

	it("returns no hits on ordinary page text", () => {
		expect(matchPlaceholders("Welcome to your dashboard")).toEqual([]);
	});

	it("can report more than one distinct hit", () => {
		const hits = matchPlaceholders("Lorem ipsum dolor, TBD");
		expect(hits.sort()).toEqual(["Lorem ipsum", "TBD"]);
	});
});

// ============================================
// resolveBaselinePath
// ============================================

describe("resolveBaselinePath", () => {
	it("returns undefined when --no-baseline is set, even with a path given", () => {
		expect(
			resolveBaselinePath(
				{ noBaseline: true, baselinePath: "custom.json" },
				() => true
			)
		).toBeUndefined();
	});

	it("uses an explicit --baseline path when it exists", () => {
		expect(
			resolveBaselinePath(
				{ noBaseline: false, baselinePath: "custom.json" },
				() => true
			)
		).toBe("custom.json");
	});

	it("throws when an explicit --baseline path does not exist", () => {
		expect(() =>
			resolveBaselinePath(
				{ noBaseline: false, baselinePath: "missing.json" },
				() => false
			)
		).toThrow("baseline file not found: missing.json");
	});

	it("falls back to the default path when it exists", () => {
		expect(resolveBaselinePath({ noBaseline: false }, () => true)).toMatch(
			BASELINE_FILENAME_RE
		);
	});

	it("returns undefined when nothing is given and the default is absent", () => {
		expect(
			resolveBaselinePath({ noBaseline: false }, () => false)
		).toBeUndefined();
	});
});

// ============================================
// summariseAxeViolations
// ============================================

describe("summariseAxeViolations", () => {
	it("counts serious+critical kinds per rule, ignoring lesser impacts", () => {
		const summary = summariseAxeViolations([
			{
				id: "button-name",
				impact: "serious",
				nodes: [{ html: "<button>" }, { html: '<a class="x">' }],
			},
			{ id: "button-name", impact: "serious", nodes: [{ html: "<div>" }] },
			{ id: "region", impact: "moderate", nodes: [{ html: "<p>" }] },
		]);
		expect(summary.violations).toEqual({
			"button-name": ["a||x", "button||", "div||"],
		});
		expect(summary.nodeCounts).toEqual({ "button-name": 3 });
		expect(summary.byImpact).toEqual({ serious: 2, moderate: 1 });
	});

	it("counts repeated elements of one kind once", () => {
		const node = { html: '<div class="b a" role="button" id="n1">' };
		const summary = summariseAxeViolations([
			{
				id: "nested-interactive",
				impact: "serious",
				nodes: [
					node,
					{ html: '<div id="n2" role="button" class="a b">' },
					{ html: '<div class="a  b" role="button">' },
				],
			},
		]);
		expect(summary.violations).toEqual({
			"nested-interactive": ["div|button|a b"],
		});
		expect(summary.nodeCounts).toEqual({ "nested-interactive": 3 });
	});

	it("counts contrast failures by colour pair", () => {
		const contrast = (fg: string, bg: string, expected = "4.5:1") => ({
			html: "<span>",
			any: [
				{
					data: { fgColor: fg, bgColor: bg, expectedContrastRatio: expected },
				},
			],
		});
		const one = summariseAxeViolations([
			{
				id: "color-contrast",
				impact: "serious",
				nodes: [
					contrast("#aaa", "#fff"),
					{ ...contrast("#aaa", "#fff"), html: "<p>" },
				],
			},
		]);
		expect(one.violations["color-contrast"]).toHaveLength(1);
		const two = summariseAxeViolations([
			{
				id: "color-contrast",
				impact: "serious",
				nodes: [contrast("#aaa", "#fff"), contrast("#bbb", "#fff")],
			},
		]);
		expect(two.violations["color-contrast"]).toHaveLength(2);
	});

	it("ranks topRules by total node count across all impacts", () => {
		const summary = summariseAxeViolations([
			{ id: "a", impact: "minor", nodes: [{}] },
			{ id: "b", impact: "critical", nodes: [{}, {}, {}] },
		]);
		expect(summary.topRules[0]).toBe("b");
	});

	it("returns empty results for no violations", () => {
		expect(summariseAxeViolations([])).toEqual({
			byImpact: {},
			topRules: [],
			violations: {},
			nodeCounts: {},
		});
	});
});

// ============================================
// buildFailReasons
// ============================================

describe("buildFailReasons", () => {
	const noProblemsDelta = {
		newRules: [],
		increasedRules: [],
		clsBudgetUsed: 0.1,
		clsExceeded: false,
	};

	it("passes with no reasons when nothing is wrong", () => {
		expect(
			buildFailReasons({
				status: 200,
				pageErrorCount: 0,
				redirectFailReason: null,
				cls: 0,
				delta: noProblemsDelta,
				placeholderHits: [],
			})
		).toEqual([]);
	});

	it("reports a bad status, page errors, a redirect and placeholder text together", () => {
		const reasons = buildFailReasons({
			status: 500,
			pageErrorCount: 2,
			redirectFailReason: "redirected to sign-in",
			cls: 0,
			delta: noProblemsDelta,
			placeholderHits: ["TODO"],
		});
		expect(reasons).toEqual([
			"status 500",
			"2 page error(s)",
			"redirected to sign-in",
			"placeholder text: TODO",
		]);
	});

	it("names an accessibility kind the entry does not list", () => {
		const reasons = buildFailReasons({
			status: 200,
			pageErrorCount: 0,
			redirectFailReason: null,
			cls: 0,
			delta: {
				...noProblemsDelta,
				increasedRules: [
					{
						id: "button-name",
						baselineCount: 1,
						currentCount: 1,
						newKinds: ["button||x"],
					},
				],
			},
			placeholderHits: [],
		});
		expect(reasons).toEqual([
			"accessibility rule(s) increased: button-name new kind(s): button||x",
		]);
	});

	it("reports a new and an increased accessibility rule", () => {
		const reasons = buildFailReasons({
			status: 200,
			pageErrorCount: 0,
			redirectFailReason: null,
			cls: 0,
			delta: {
				newRules: ["image-alt"],
				increasedRules: [
					{
						id: "color-contrast",
						baselineCount: 2,
						currentCount: 5,
						newKinds: [],
					},
				],
				clsBudgetUsed: 0.1,
				clsExceeded: false,
			},
			placeholderHits: [],
		});
		expect(reasons).toEqual([
			"new accessibility rule(s): image-alt",
			"accessibility rule(s) increased: color-contrast 2->5",
		]);
	});

	it("with --only, reports only the listed categories' reasons", () => {
		const reasons = buildFailReasons({
			status: 500,
			pageErrorCount: 1,
			redirectFailReason: "redirected to sign-in",
			cls: 0,
			delta: noProblemsDelta,
			placeholderHits: ["TODO"],
			only: new Set(["status", "placeholders"]),
		});
		expect(reasons).toEqual(["status 500", "placeholder text: TODO"]);
	});

	it("with --only excluding a11y and cls, an a11y/cls-only problem passes", () => {
		const reasons = buildFailReasons({
			status: 200,
			pageErrorCount: 0,
			redirectFailReason: null,
			cls: 0.5,
			delta: {
				newRules: ["image-alt"],
				increasedRules: [],
				clsBudgetUsed: 0.1,
				clsExceeded: true,
			},
			placeholderHits: [],
			only: new Set(["status", "errors", "placeholders"]),
		});
		expect(reasons).toEqual([]);
	});
});

// ============================================
// signInFailureMessage
// ============================================

describe("signInFailureMessage", () => {
	it("wraps the detail in a consistent, actionable message", () => {
		expect(signInFailureMessage("timed out")).toBe(
			"sign-in failed: check SEED_USER_PASSWORD or --storage-state (timed out)"
		);
	});
});

// ============================================
// resolveFilledPath
// ============================================

describe("resolveFilledPath", () => {
	it("fills every param and caches each lookup across calls", async () => {
		let queries = 0;
		const client = {
			query: () => {
				queries++;
				return Promise.resolve({ rows: [{ id: "case-1" }] });
			},
		} as unknown as Client;
		const cache = new Map();
		const first = await resolveFilledPath(
			"/case/{caseId}",
			["caseId"],
			cache,
			client
		);
		const second = await resolveFilledPath(
			"/case/{caseId}",
			["caseId"],
			cache,
			client
		);
		expect(first).toEqual({ filled: "/case/case-1" });
		expect(second).toEqual({ filled: "/case/case-1" });
		expect(queries).toBe(1);
	});

	it("reports a skip reason and stops at the first unresolvable param", async () => {
		const client = fakeClient([]);
		const result = await resolveFilledPath(
			"/case/{caseId}",
			["caseId"],
			new Map(),
			client
		);
		expect(result.filled).toBeUndefined();
		expect(result.skipReason).toMatch(NO_SEED_CASE_RE);
	});
});

// ============================================
// discoverAllPaths
// ============================================

describe("discoverAllPaths", () => {
	const originalDbUrl = process.env.DATABASE_URL;

	afterEach(() => {
		if (originalDbUrl === undefined) {
			Reflect.deleteProperty(process.env, "DATABASE_URL");
		} else {
			process.env.DATABASE_URL = originalDbUrl;
		}
	});

	it("discovers every non-api page route, skipping dynamic ones without a database", async () => {
		Reflect.deleteProperty(process.env, "DATABASE_URL");
		const { toCheck, skipped } = await discoverAllPaths();
		expect(toCheck).toContain("/dashboard");
		expect(toCheck.every((p) => !p.includes("{"))).toBe(true);
		expect(skipped.length).toBeGreaterThan(0);
		expect(skipped.every((s) => NO_DATABASE_URL_RE.test(s.reason))).toBe(true);
	});
});

// ============================================
// checkPage
// ============================================

interface FakePageOptions {
	axeViolations?: Array<{ id: string; impact?: string; nodes: unknown[] }>;
	bodyHtml?: string;
	clsValue?: number;
	finalUrl?: string;
	gotoThrows?: Error;
	status?: number | null;
}

/**
 * A Page/BrowserContext double built for jsdom (the unit project's test
 * environment): evaluate() runs the given function against the *real*
 * document jsdom provides, so checkPage's own DOM-reading logic (CLS,
 * placeholder scan) executes for real; only navigation and axe.run() are
 * stubbed, since there is no browser to load a page or a script tag in.
 */
function makeFakeContext(opts: FakePageOptions = {}): BrowserContext {
	document.body.innerHTML = opts.bodyHtml ?? "<div>Welcome</div>";
	(window as unknown as { __clsValue: number }).__clsValue = opts.clsValue ?? 0;
	(window as unknown as { axe: { run: () => Promise<unknown> } }).axe = {
		run: () => Promise.resolve({ violations: opts.axeViolations ?? [] }),
	};
	const page = {
		on: () => undefined,
		goto: (_path: string) => {
			if (opts.gotoThrows) {
				return Promise.reject(opts.gotoThrows);
			}
			return Promise.resolve({ status: () => opts.status ?? 200 });
		},
		url: () => opts.finalUrl ?? "http://localhost:3000/dashboard",
		waitForTimeout: () => Promise.resolve(),
		addScriptTag: () => Promise.resolve(),
		evaluate: (fn: (arg?: unknown) => unknown, arg?: unknown) =>
			Promise.resolve(fn(arg)),
		close: () => Promise.resolve(),
	};
	return { newPage: () => Promise.resolve(page) } as unknown as BrowserContext;
}

describe("checkPage", () => {
	afterEach(() => {
		document.body.innerHTML = "";
	});

	it("passes a clean page with no baseline entry", async () => {
		const context = makeFakeContext({ status: 200 });
		const result = await checkPage(
			context,
			"/dashboard",
			0.1,
			{},
			"/dashboard"
		);
		expect(result.pass).toBe(true);
		expect(result.status).toBe(200);
		expect(result.failReasons).toEqual([]);
	});

	it("fails on a new critical accessibility violation", async () => {
		const context = makeFakeContext({
			axeViolations: [{ id: "button-name", impact: "critical", nodes: [1] }],
		});
		const result = await checkPage(context, "/x", 0.1, {}, "/x");
		expect(result.pass).toBe(false);
		expect(result.failReasons[0]).toMatch(NEW_A11Y_RULE_RE);
	});

	it("records a navigation failure as a page error and fails", async () => {
		const context = makeFakeContext({ gotoThrows: new Error("boom") });
		const result = await checkPage(context, "/x", 0.1, {}, "/x");
		expect(result.pageErrors[0]).toMatch(NAVIGATION_FAILED_RE);
		expect(result.pass).toBe(false);
	});

	it("fails a signed-in check that lands on the sign-in page", async () => {
		const context = makeFakeContext({
			finalUrl: "http://localhost:3000/login",
		});
		const result = await checkPage(
			context,
			"/dashboard",
			0.1,
			{},
			"/dashboard"
		);
		expect(result.failReasons).toContain("redirected to sign-in");
	});

	it("does not fail on a violation already in the baseline", async () => {
		const context = makeFakeContext({
			axeViolations: [{ id: "color-contrast", impact: "serious", nodes: [1] }],
		});
		const baseline: Baseline = {
			"/x": { violations: { "color-contrast": 1 }, cls: 0 },
		};
		const result = await checkPage(context, "/x", 0.1, baseline, "/x");
		expect(result.pass).toBe(true);
	});

	it("compares a page with the entry for its exact path before its template", async () => {
		const violations = [
			{ id: "nested-interactive", impact: "serious", nodes: [1] },
		];
		const baseline: Baseline = {
			"/docs": { violations: {}, cls: 0 },
			"/docs/a": { violations: { "nested-interactive": 1 }, cls: 0 },
		};
		// Only accessibility is at issue here, so the docs content rule is left out.
		const only = new Set(["a11y"] as const);
		const exact = await checkPage(
			makeFakeContext({ axeViolations: violations }),
			"/docs/a",
			0.1,
			baseline,
			"/docs",
			only
		);
		expect(exact.pass).toBe(true);
		const other = await checkPage(
			makeFakeContext({ axeViolations: violations }),
			"/docs/b",
			0.1,
			baseline,
			"/docs",
			only
		);
		expect(other.pass).toBe(false);
	});

	it("keys a node on its full opening tag when axe's html is cut short", async () => {
		const long = "inline-flex items-center justify-center gap-2 rounded-md";
		const context = makeFakeContext({
			bodyHtml: `<button id="a" class="${long} bg-red-500"></button><button id="b" class="${long} bg-blue-500"></button>`,
			axeViolations: [
				{
					id: "button-name",
					impact: "critical",
					nodes: [
						{
							target: ["#a"],
							html: '<button id="a" class="inline-flex items-c',
						},
						{
							target: ["#b"],
							html: '<button id="b" class="inline-flex items-c',
						},
					],
				},
			],
		});
		const result = await checkPage(context, "/x", 0.1, {}, "/x");
		expect(result.axe.violations["button-name"]).toHaveLength(2);
	});

	it("keeps axe's html for failing elements inside a shadow root, so they count as separate kinds", async () => {
		const context = makeFakeContext({
			bodyHtml: '<div id="host" class="viewer"></div>',
			axeViolations: [
				{
					id: "button-name",
					impact: "critical",
					nodes: [
						{
							target: [["#host", "#inner-a"]],
							html: '<button id="inner-a" class="icon-a">',
						},
						{
							target: [["#host", "#inner-b"]],
							html: '<button id="inner-b" class="icon-b">',
						},
					],
				},
			],
		});
		const result = await checkPage(context, "/x", 0.1, {}, "/x");
		expect(result.axe.violations["button-name"]).toHaveLength(2);
	});

	it("reports the address a page has moved to by the time it is closed", async () => {
		const context = makeFakeContext();
		const page = await context.newPage();
		let address = "http://localhost:3000/dashboard";
		page.url = () => address;
		page.waitForTimeout = () => {
			address = "http://localhost:3000/login";
			return Promise.resolve();
		};
		const result = await checkPage(
			context,
			"/dashboard",
			0.1,
			{},
			"/dashboard"
		);
		expect(result.finalUrl).toBe("http://localhost:3000/login");
		expect(result.failReasons).toContain("redirected to sign-in");
	});

	/** Checks /dashboard on a page whose address is `loaded` until the wait, then `final`. */
	async function checkMovingPage(loaded: string, final: string) {
		const context = makeFakeContext();
		const page = await context.newPage();
		let address = `http://localhost:3000${loaded}`;
		page.url = () => address;
		page.waitForTimeout = () => {
			address = `http://localhost:3000${final}`;
			return Promise.resolve();
		};
		return checkPage(context, "/dashboard", 0.1, {}, "/dashboard");
	}

	it("fails a page that passes through the sign-in page", async () => {
		const result = await checkMovingPage("/login", "/dashboard");
		expect(result.failReasons).toEqual(["redirected to sign-in"]);
		expect(result.finalUrl).toBe("http://localhost:3000/dashboard");
		expect(result.redirectedTo).toBeNull();
	});

	it("passes a page that is redirected to somewhere other than sign-in", async () => {
		const result = await checkMovingPage("/discover", "/discover");
		expect(result.pass).toBe(true);
		expect(result.redirectedTo).toBe("/discover");
	});

	it("fails a page whose accessibility scan did not run", async () => {
		const context = makeFakeContext();
		(window as unknown as { axe: unknown }).axe = {
			run: () => Promise.reject(new Error("scan broke")),
		};
		const result = await checkPage(context, "/x", 0.1, {}, "/x");
		expect(result.pass).toBe(false);
		expect(result.failReasons[0]).toMatch(SCAN_DID_NOT_RUN_RE);
	});

	it("with --only status,errors,placeholders, a new a11y violation is measured but does not fail the page", async () => {
		const context = makeFakeContext({
			axeViolations: [{ id: "button-name", impact: "critical", nodes: [1] }],
		});
		const result = await checkPage(
			context,
			"/x",
			0.1,
			{},
			"/x",
			new Set(["status", "errors", "placeholders"])
		);
		expect(result.pass).toBe(true);
		expect(result.failReasons).toEqual([]);
		expect(result.axe.violations["button-name"]).toHaveLength(1);
		expect(result.baselineDelta.newRules).toEqual(["button-name"]);
	});
});

// ============================================
// reportResults
// ============================================

describe("reportResults", () => {
	let dir: string;

	function baseArgs(overrides: Partial<ReturnType<typeof parseArgs>> = {}) {
		return {
			...parseArgs(["--base-url", "http://localhost:3000", "--all"]),
			...overrides,
		};
	}

	function fakeResult(overrides: Partial<PageResult> = {}): PageResult {
		return {
			path: "/x",
			routeTemplate: "/x",
			status: 200,
			finalUrl: "http://localhost:3000/x",
			redirectedTo: null,
			pageErrors: [],
			consoleErrors: [],
			cls: 0.01,
			axe: {
				byImpact: {},
				topRules: [],
				violations: {},
				nodeCounts: {},
			},
			placeholderHits: [],
			contentFailure: null,
			pass: true,
			failReasons: [],
			baselineDelta: { newRules: [], increasedRules: [], clsBudgetUsed: 0.1 },
			...overrides,
		};
	}

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "report-results-test-"));
	});

	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
		process.exitCode = 0;
	});

	it("sets exit code 0 when every page passes", () => {
		reportResults([fakeResult()], [], baseArgs());
		expect(process.exitCode).toBe(0);
	});

	it("sets exit code 1 when any page fails", () => {
		reportResults([fakeResult({ pass: false })], [], baseArgs());
		expect(process.exitCode).toBe(1);
	});

	it("writes the baseline file from the run's results, rounding cls to 4dp", () => {
		const outPath = path.join(dir, "baseline.json");
		reportResults(
			[
				fakeResult({
					routeTemplate: "/x",
					axe: {
						byImpact: {},
						topRules: [],
						violations: { "image-alt": ["img||"] },
						nodeCounts: { "image-alt": 1 },
					},
					cls: 0.020_004_9,
				}),
			],
			[],
			baseArgs({ all: false, writeBaseline: true, baselinePath: outPath })
		);
		const written = JSON.parse(fs.readFileSync(outPath, "utf8"));
		expect(written).toEqual({
			"/x": { violations: { "image-alt": ["img||"] }, cls: 0.02 },
		});
	});

	const writeOver = (existing: Baseline, all: boolean) => {
		const outPath = path.join(dir, "baseline.json");
		fs.writeFileSync(outPath, JSON.stringify(existing));
		reportResults(
			[
				fakeResult({
					path: "/dashboard",
					routeTemplate: "/dashboard",
					finalUrl: null,
				}),
			],
			[
				{
					path: "/discover/{slug}",
					reason: "no currently-published seed case",
				},
			],
			baseArgs({ all, writeBaseline: true, baselinePath: outPath })
		);
		return Object.keys(JSON.parse(fs.readFileSync(outPath, "utf8")));
	};
	const entry = { violations: {}, cls: 0 };

	it("with --all, drops only the entries no page file can use", () => {
		const kept = [
			"/discover/{slug}",
			"/docs/curriculum/tea-trainee/01-first-sip/exploration",
		];
		const keys = writeOver(
			{
				"/no-such-page": entry,
				"/gone/{id}": entry,
				[kept[0] as string]: entry,
				[kept[1] as string]: entry,
			},
			true
		);
		expect(keys).toEqual(["/dashboard", ...kept]);
	});

	it("with --all, drops the entry of a deleted documentation page", () => {
		const keys = writeOver(
			{ "/docs": entry, "/docs/no-such-page": entry },
			true
		);
		expect(keys).toEqual(["/dashboard", "/docs"]);
	});

	it("without --all, keeps the entry of a deleted page", () => {
		expect(writeOver({ "/no-such-page": entry }, false)).toEqual([
			"/dashboard",
			"/no-such-page",
		]);
	});

	it("exits non-zero and writes no baseline when a scan did not run", () => {
		const outPath = path.join(dir, "baseline.json");
		reportResults(
			[
				fakeResult({
					axe: {
						byImpact: { error: 1 },
						topRules: ["boom"],
						violations: {},
						nodeCounts: {},
					},
				}),
			],
			[],
			baseArgs({ writeBaseline: true, baselinePath: outPath })
		);
		expect(fs.existsSync(outPath)).toBe(false);
		expect(process.exitCode).toBe(1);
	});

	it("writes the JSON results file when --json is set", () => {
		const outPath = path.join(dir, "out.json");
		reportResults([fakeResult()], [], baseArgs({ jsonOut: outPath }));
		const written = JSON.parse(fs.readFileSync(outPath, "utf8"));
		expect(written.results).toHaveLength(1);
		expect(written.skipped).toEqual([]);
	});
});

// ============================================
// mergeBaseline
// ============================================

describe("mergeBaseline", () => {
	const result = (
		routeTemplate: string,
		violations: Record<string, string[]>,
		cls = 0,
		path = routeTemplate
	) => ({ path, routeTemplate, cls, axe: { violations } });

	it("keeps entries for routes not checked", () => {
		const existing: Baseline = {
			"/a": { violations: { "image-alt": 2 }, cls: 0.05 },
			"/b": { violations: {}, cls: 0 },
		};
		const merged = mergeBaseline(existing, [
			result("/b", { label: ["x"] }, 0.01),
		]);
		expect(merged["/a"]).toEqual(existing["/a"]);
		expect(merged["/b"]).toEqual({ violations: { label: ["x"] }, cls: 0.01 });
	});

	it("keeps the kinds found on any path of one template", () => {
		const merged = mergeBaseline({}, [
			result("/docs", { "color-contrast": ["b", "c"], label: ["l"] }, 0.02),
			result("/docs", { "color-contrast": ["a", "c"] }, 0.01),
		]);
		expect(merged["/docs"]).toEqual({
			violations: { "color-contrast": ["a", "b", "c"], label: ["l"] },
			cls: 0.02,
		});
	});

	it("raises a recorded layout shift but lowers it only when asked", () => {
		const existing: Baseline = { "/a": { violations: {}, cls: 0.09 } };
		const cls = (measured: number, lowerCls?: boolean) =>
			mergeBaseline(existing, [result("/a", {}, measured)], { lowerCls })["/a"]
				?.cls;
		expect(cls(0.02)).toBe(0.09);
		expect(cls(0.12)).toBe(0.12);
		expect(cls(0.02, true)).toBe(0.02);
	});

	it("refuses to merge a result whose accessibility scan did not run", () => {
		const failed = {
			path: "/x",
			routeTemplate: "/x",
			cls: 0,
			axe: { byImpact: { error: 1 }, topRules: ["boom"], violations: {} },
		};
		expect(() => mergeBaseline({}, [failed])).toThrow(REFUSING_RE);
	});

	describe("refuses a page that did not load properly", () => {
		const loaded = {
			path: "/x",
			routeTemplate: "/x",
			cls: 0,
			axe: { violations: {} },
		};

		it("on an error status", () => {
			expect(() => mergeBaseline({}, [{ ...loaded, status: 500 }])).toThrow(
				NOT_LOADED_RE
			);
		});

		it("when navigation produced no status", () => {
			expect(() => mergeBaseline({}, [{ ...loaded, status: null }])).toThrow(
				NOT_LOADED_RE
			);
		});

		it("on page errors", () => {
			expect(() =>
				mergeBaseline({}, [{ ...loaded, status: 200, pageErrors: ["boom"] }])
			).toThrow(NOT_LOADED_RE);
		});

		it("on a redirect to sign-in", () => {
			expect(() =>
				mergeBaseline({}, [
					{ ...loaded, status: 200, finalUrl: "http://localhost:3000/login" },
				])
			).toThrow(NOT_LOADED_RE);
		});

		it("on a redirect to another page", () => {
			expect(() =>
				mergeBaseline({}, [
					{
						...loaded,
						status: 200,
						finalUrl: "http://localhost:3000/dashboard",
					},
				])
			).toThrow(NOT_LOADED_RE);
		});

		it("but writes a page that loaded", () => {
			const merged = mergeBaseline({}, [
				{
					...loaded,
					status: 200,
					pageErrors: [],
					finalUrl: "http://localhost:3000/x",
				},
			]);
			expect(merged["/x"]).toEqual({ violations: {}, cls: 0 });
		});
	});

	it("refuses the result of a check that threw", () => {
		expect(() =>
			mergeBaseline({}, [checkThrewResult("/x", "/x", 0.1, new Error("e"))])
		).toThrow(REFUSING_RE);
	});

	it("writes a page to its own entry when its exact path already has one", () => {
		const existing: Baseline = {
			"/docs": { violations: { label: 1 }, cls: 0 },
			"/docs/a": { violations: { "nested-interactive": 9 }, cls: 0 },
		};
		const merged = mergeBaseline(existing, [
			result("/docs", { "nested-interactive": ["n"] }, 0, "/docs/a"),
			result("/docs", { label: ["l"] }, 0, "/docs/b"),
		]);
		expect(merged["/docs/a"]).toEqual({
			violations: { "nested-interactive": ["n"] },
			cls: 0,
		});
		expect(merged["/docs"]).toEqual({ violations: { label: ["l"] }, cls: 0 });
		expect(merged["/docs/b"]).toBeUndefined();
	});
});

// ============================================
// writeBaselineFile
// ============================================

describe("writeBaselineFile", () => {
	it("writes nothing when a result's accessibility scan did not run", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "write-baseline-test-"));
		const outPath = path.join(dir, "baseline.json");
		const failed = {
			path: "/x",
			routeTemplate: "/x",
			cls: 0,
			axe: { byImpact: { error: 1 }, topRules: ["boom"], violations: {} },
		} as unknown as PageResult;
		expect(() => writeBaselineFile(outPath, [failed])).toThrow(REFUSING_RE);
		const exists = fs.existsSync(outPath);
		fs.rmSync(dir, { recursive: true, force: true });
		expect(exists).toBe(false);
	});

	it("keeps entries already in the file for pages not checked", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "write-baseline-test-"));
		const outPath = path.join(dir, "baseline.json");
		fs.writeFileSync(
			outPath,
			JSON.stringify({ "/a": { violations: { label: 4 }, cls: 0.01 } })
		);
		writeBaselineFile(outPath, [
			{
				path: "/b",
				routeTemplate: "/b",
				cls: 0,
				axe: { violations: { "image-alt": ["img||"] } },
			} as unknown as PageResult,
		]);
		const written = JSON.parse(fs.readFileSync(outPath, "utf8"));
		fs.rmSync(dir, { recursive: true, force: true });
		expect(written["/a"]).toEqual({ violations: { label: 4 }, cls: 0.01 });
		expect(written["/b"]).toEqual({
			violations: { "image-alt": ["img||"] },
			cls: 0,
		});
	});
});

// ============================================
// isSignedOutRoute
// ============================================

describe("isSignedOutRoute", () => {
	it("treats a sign-in page with a query string as signed out", () => {
		expect(isSignedOutRoute("/reset-password?token=x")).toBe(true);
	});

	it("treats other pages as signed in", () => {
		expect(isSignedOutRoute("/dashboard")).toBe(false);
	});
});

// ============================================
// violationKind
// ============================================

describe("violationKind", () => {
	it("keeps the class list of a tag whose class contains a >", () => {
		const html = '<button class="[&>span]:flex z a" type="button">';
		expect(violationKind("button-name", { html })).toBe(
			"button||[&>span]:flex a z"
		);
	});

	it("reads the role from the role attribute, not a data-role attribute", () => {
		expect(
			violationKind("button-name", {
				html: '<div data-role="row" role="button">',
			})
		).toBe("div|button|");
	});

	it("reads the classes from the class attribute, not a data-slot-class attribute", () => {
		expect(
			violationKind("button-name", {
				html: '<div data-slot-class="x" class="b a">',
			})
		).toBe("div||a b");
	});

	it("separates two buttons whose long class lists differ late", () => {
		const common = "inline-flex items-center justify-center gap-2 rounded-md";
		const a = violationKind("button-name", {
			html: `<button class="${common} bg-red-500">`,
		});
		const b = violationKind("button-name", {
			html: `<button class="${common} bg-blue-500">`,
		});
		expect(a).not.toBe(b);
	});
});
