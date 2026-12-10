#!/usr/bin/env -S bun x --no-install tsx
/**
 * check-pages.ts — load a set of pages in a real browser and report whether
 * each one is fit to ship: HTTP status, page/console errors, layout shift,
 * accessibility violations and placeholder text.
 *
 * GET navigations only. Never clicks a button or submits a form, so --all
 * cannot change data.
 *
 * Usage:
 *   bun x --no-install tsx scripts/check-pages.ts --base-url <url> <path> [<path> ...]
 *   bun x --no-install tsx scripts/check-pages.ts --base-url <url> --all
 *
 * Options:
 *   --base-url <url>        required
 *   --all                   check every page route under app/ (page.tsx,
 *                           excluding API routes), filling dynamic segments
 *                           from the database DATABASE_URL points at; any
 *                           explicit paths are checked as well
 *   --storage-state <file>  reuse an existing signed-in session instead of
 *                           logging in as the seed user
 *   --only <list>           comma-separated subset of status,errors,
 *                           placeholders,a11y,cls. Only the listed checks
 *                           can fail a page (via failReasons/pass); every
 *                           check still runs and its result is still on
 *                           PageResult (axe, cls, placeholderHits, ...).
 *                           Default: all five can fail.
 *   --json <file>           also write the full result array as JSON
 *   --cls-budget <n>        cumulative layout shift budget (default 0.1)
 *   --baseline <file>       known-problems baseline, keyed by route template
 *                           (default: .a11y-baseline.json at the repo root,
 *                           if present)
 *   --no-baseline           ignore any baseline file; every violation and
 *                           any layout shift over --cls-budget fails
 *   --write-baseline        after the run, (re)write the baseline file (the
 *                           one named by --baseline, or the default path)
 *                           from this run's results; entries for routes not
 *                           checked in this run are kept
 *
 * Counts are kinds of failing element, not elements (see violationKind), so
 * repeated content does not raise them. The sign-in pages (SIGNED_OUT_ROUTES)
 * are checked in a context with no session.
 *
 * A page fails an accessibility check only on a *new* problem: a rule whose
 * serious+critical kind count exceeds the baseline's count for that route,
 * or a rule the baseline does not mention at all. A route absent from the
 * baseline is treated as having zero known violations. Layout shift fails
 * only past max(--cls-budget, baseline cls + 0.02). With --no-baseline (or
 * no baseline file and no route entry), every route is treated as having no
 * known problems, so any violation or any shift over budget fails.
 *
 * Sign-in (when --storage-state is not given) uses SEED_USER_PASSWORD and
 * the same form flow as e2e/helpers/auth.ts, signing in as seed user
 * "chris". Never writes typed values anywhere: no traces, no screenshots,
 * no HTML reports.
 */

import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { type BrowserContext, chromium, type Page } from "@playwright/test";
import { Client } from "pg";
import { signIn } from "../e2e/helpers/auth";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const APP_DIR = path.join(REPO_ROOT, "app");
const AXE_SCRIPT_PATH = require.resolve("axe-core/axe.min.js");
const DEFAULT_BASELINE_PATH = path.join(REPO_ROOT, ".a11y-baseline.json");

/**
 * A page fails if its visible text contains any of these, matched whole-word
 * (case-sensitive) where the pattern is alphanumeric, and as a literal
 * substring otherwise. Code samples (<pre>/<code>) are excluded before
 * matching, so a docs page showing "TODO" in an example snippet does not
 * trip this. Tune only with evidence of a real false positive.
 */
export const PLACEHOLDER_PATTERNS = [
	"Lorem ipsum",
	"TODO",
	"TBD",
	"PLACEHOLDER",
	"undefined",
	"NaN",
	"[object Object]",
];

/** The five checks a page result can fail on; --only picks a subset. */
export const CHECK_CATEGORIES = [
	"status",
	"errors",
	"placeholders",
	"a11y",
	"cls",
] as const;

export type CheckCategory = (typeof CHECK_CATEGORIES)[number];

interface Args {
	all: boolean;
	baselinePath?: string;
	baseUrl: string;
	clsBudget: number;
	jsonOut?: string;
	noBaseline: boolean;
	only?: Set<CheckCategory>;
	paths: string[];
	storageState?: string;
	writeBaseline: boolean;
}

function requireValue(argv: string[], i: number, flag: string): string {
	const v = argv[i];
	if (v === undefined) {
		throw new Error(`${flag} requires a value`);
	}
	return v;
}

/** Parses --only's comma-separated value, rejecting anything not in CHECK_CATEGORIES. */
export function parseOnly(value: string): Set<CheckCategory> {
	const categories = value.split(",").map((s) => s.trim());
	const result = new Set<CheckCategory>();
	for (const category of categories) {
		if (!(CHECK_CATEGORIES as readonly string[]).includes(category)) {
			throw new Error(
				`--only: unknown check "${category}" (expected one of ${CHECK_CATEGORIES.join(", ")})`
			);
		}
		result.add(category as CheckCategory);
	}
	return result;
}

export function parseArgs(argv: string[]): Args {
	const args: Args = {
		baseUrl: "",
		all: false,
		paths: [],
		clsBudget: 0.1,
		noBaseline: false,
		writeBaseline: false,
	};
	let i = 0;
	while (i < argv.length) {
		const a = argv[i];
		if (a === undefined) {
			break;
		}
		switch (a) {
			case "--base-url":
				i++;
				args.baseUrl = requireValue(argv, i, "--base-url");
				break;
			case "--all":
				args.all = true;
				break;
			case "--storage-state":
				i++;
				args.storageState = requireValue(argv, i, "--storage-state");
				break;
			case "--only":
				i++;
				args.only = parseOnly(requireValue(argv, i, "--only"));
				break;
			case "--json":
				i++;
				args.jsonOut = requireValue(argv, i, "--json");
				break;
			case "--cls-budget":
				i++;
				args.clsBudget = Number(requireValue(argv, i, "--cls-budget"));
				break;
			case "--baseline":
				i++;
				args.baselinePath = requireValue(argv, i, "--baseline");
				break;
			case "--no-baseline":
				args.noBaseline = true;
				break;
			case "--write-baseline":
				args.writeBaseline = true;
				break;
			default:
				if (a.startsWith("--")) {
					throw new Error(`unknown flag: ${a}`);
				}
				args.paths.push(a);
		}
		i++;
	}
	if (!args.baseUrl) {
		throw new Error("--base-url is required");
	}
	if (!(args.all || args.paths.length > 0)) {
		throw new Error("provide --all or at least one path");
	}
	if (!Number.isFinite(args.clsBudget)) {
		throw new Error("--cls-budget must be a number");
	}
	return args;
}

// ============================================
// Route discovery (--all) and route-template matching
// ============================================

export function findPageFiles(dir: string, acc: string[] = []): string[] {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		if (entry.name.startsWith("_")) {
			continue; // Next.js private folder — not a route
		}
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			findPageFiles(full, acc);
		} else if (entry.name === "page.tsx" || entry.name === "page.ts") {
			acc.push(full);
		}
	}
	return acc;
}

const ROUTE_GROUP_RE = /^\(.+\)$/;
const OPTIONAL_CATCHALL_RE = /^\[\[\.\.\.(.+)\]\]$/;
const CATCHALL_RE = /^\[\.\.\.(.+)\]$/;
const DYNAMIC_SEGMENT_RE = /^\[(.+)\]$/;

interface RouteTemplate {
	/** true when the route ends in an optional catch-all, so it also serves every path beneath `template` */
	optionalCatchAll?: true;
	/** dynamic segment names appearing in `template`, in order */
	params: string[];
	/** e.g. "/discover/{slug}" */
	template: string;
}

export function toRouteTemplate(filePath: string): RouteTemplate {
	const rel = path.relative(APP_DIR, path.dirname(filePath)).split(path.sep);
	const params: string[] = [];
	const outSegments: string[] = [];
	let hasOptionalCatchAll = false;
	for (const seg of rel) {
		if (seg === ".") {
			continue;
		}
		if (ROUTE_GROUP_RE.test(seg)) {
			continue; // route group — not part of the URL
		}
		const optionalCatchAll = seg.match(OPTIONAL_CATCHALL_RE);
		if (optionalCatchAll) {
			hasOptionalCatchAll = true; // resolves to the parent path with no extra segment
			continue;
		}
		const catchAll = seg.match(CATCHALL_RE);
		if (catchAll?.[1]) {
			params.push(catchAll[1]);
			outSegments.push(`{${catchAll[1]}}`);
			continue;
		}
		const dynamic = seg.match(DYNAMIC_SEGMENT_RE);
		if (dynamic?.[1]) {
			params.push(dynamic[1]);
			outSegments.push(`{${dynamic[1]}}`);
			continue;
		}
		outSegments.push(seg);
	}
	const template = `/${outSegments.join("/")}`;
	return hasOptionalCatchAll
		? { template, params, optionalCatchAll: true }
		: { template, params };
}

const REGEX_ESCAPE_RE = /[.*+?^${}()|[\]\\]/g;

/** Turns a route template like "/discover/{slug}" into a regex matching any filled path. */
export function buildRouteRegex(template: string): RegExp {
	const pattern = template
		.split("/")
		.map((seg) =>
			seg.startsWith("{") && seg.endsWith("}")
				? "[^/]+"
				: seg.replace(REGEX_ESCAPE_RE, "\\$&")
		)
		.join("/");
	return new RegExp(`^${pattern}$`);
}

/**
 * Finds which known route template a filled path belongs to, so an
 * explicitly-listed path (not just --all) can be looked up in the
 * baseline. Static templates are tried before dynamic ones, so
 * "/discover/new" wins over "/discover/{slug}". Optional catch-all templates (`catchAllTemplates`) are
 * tried last and match their own path and anything beneath it, so every docs
 * page shares the "/docs" entry. Falls back to the bare pathname (its own
 * "template") when nothing matches, which the baseline then treats as
 * unbaselined.
 */
export function matchRouteTemplate(
	routePath: string,
	templates: string[],
	catchAllTemplates: string[] = []
): string {
	const pathname = routePath.split("?")[0] ?? routePath;
	const ordered = [...templates].sort(
		(a, b) => Number(a.includes("{")) - Number(b.includes("{"))
	);
	for (const template of ordered) {
		if (buildRouteRegex(template).test(pathname)) {
			return template;
		}
	}
	for (const template of catchAllTemplates) {
		if (
			template !== "/" &&
			(pathname === template || pathname.startsWith(`${template}/`))
		) {
			return template;
		}
	}
	return pathname;
}

function getKnownRoutes(): { catchAll: string[]; templates: string[] } {
	const routes = findPageFiles(APP_DIR)
		.filter((f) => !f.split(path.sep).includes("api"))
		.map((f) => toRouteTemplate(f));
	return {
		templates: routes.map((r) => r.template),
		catchAll: routes.filter((r) => r.optionalCatchAll).map((r) => r.template),
	};
}

interface ParamResolution {
	reason?: string;
	value?: string;
}

/** Seed-data lookups for the dynamic segments this app currently defines. */
export async function resolveParam(
	client: Client | null,
	name: string
): Promise<ParamResolution> {
	if (!client) {
		return {
			reason: "DATABASE_URL not set — cannot resolve dynamic route parameters",
		};
	}
	switch (name) {
		case "caseId": {
			const r = await client.query(
				`SELECT ac.id FROM assurance_cases ac
				 JOIN users u ON u.id = ac.created_by_id
				 WHERE u.username = 'chris' AND ac.deleted_at IS NULL
				 ORDER BY (SELECT COUNT(*) FROM assurance_elements ae WHERE ae.case_id = ac.id AND ae.deleted_at IS NULL) DESC,
				   ac.created_at ASC LIMIT 1`
			);
			return r.rows[0]
				? { value: r.rows[0].id }
				: { reason: "no seed case owned by chris" };
		}
		case "slug": {
			const r = await client.query(
				`SELECT slug FROM published_assurance_cases
				 WHERE is_current = true AND archived_at IS NULL
				 ORDER BY created_at DESC LIMIT 1`
			);
			return r.rows[0]
				? { value: r.rows[0].slug }
				: { reason: "no currently-published seed case" };
		}
		case "id": {
			const r = await client.query(
				`SELECT tm.team_id AS id FROM team_members tm
				 JOIN users u ON u.id = tm.user_id
				 WHERE u.username = 'chris' LIMIT 1`
			);
			return r.rows[0]
				? { value: r.rows[0].id }
				: { reason: "seed user chris is not a member of any seed team" };
		}
		case "token": {
			// Invite tokens are stored only as hashes, so no token in the
			// database can be put into a link.
			return { reason: "invite tokens are stored only as hashes" };
		}
		default:
			return {
				reason: `no seed lookup defined for dynamic parameter "${name}"`,
			};
	}
}

interface SkippedRoute {
	path: string;
	reason: string;
}

/** Fills every dynamic segment in one route template, caching each param's DB lookup across routes. */
export async function resolveFilledPath(
	template: string,
	params: string[],
	cache: Map<string, ParamResolution>,
	client: Client | null
): Promise<{ filled?: string; skipReason?: string }> {
	let filled = template;
	for (const param of params) {
		if (!cache.has(param)) {
			cache.set(param, await resolveParam(client, param));
		}
		const resolution = cache.get(param) as ParamResolution;
		if (resolution.value === undefined) {
			return {
				skipReason: resolution.reason ?? `could not resolve {${param}}`,
			};
		}
		filled = filled.replace(`{${param}}`, resolution.value);
	}
	return { filled };
}

export async function discoverAllPaths(): Promise<{
	toCheck: string[];
	skipped: SkippedRoute[];
}> {
	const files = findPageFiles(APP_DIR).filter(
		(f) => !f.split(path.sep).includes("api")
	);
	const dbUrl = process.env.DATABASE_URL;
	const client = dbUrl ? new Client({ connectionString: dbUrl }) : null;
	if (client) {
		await client.connect();
	}
	const cache = new Map<string, ParamResolution>();
	const toCheck: string[] = [];
	const skipped: SkippedRoute[] = [];
	try {
		for (const file of files) {
			const { template, params } = toRouteTemplate(file);
			if (params.length === 0) {
				toCheck.push(template);
				continue;
			}
			const { filled, skipReason } = await resolveFilledPath(
				template,
				params,
				cache,
				client
			);
			if (skipReason) {
				skipped.push({ path: template, reason: skipReason });
			} else if (filled) {
				toCheck.push(filled);
			}
		}
	} finally {
		if (client) {
			await client.end();
		}
	}
	return { toCheck, skipped };
}

// ============================================
// Known-problems baseline
// ============================================

export interface BaselineEntry {
	cls: number;
	violations: Record<string, number>;
}

export type Baseline = Record<string, BaselineEntry>;

export interface BaselineDelta {
	clsBudgetUsed: number;
	clsExceeded: boolean;
	increasedRules: Array<{
		baselineCount: number;
		currentCount: number;
		id: string;
	}>;
	newRules: string[];
}

/**
 * Compares one page's current axe rule counts and CLS to its baseline
 * entry. A route with no entry is treated as zero known violations and the
 * plain budget — the same result --no-baseline gives for every route.
 */
export function compareToBaseline(
	current: { cls: number; violations: Record<string, number> },
	baselineEntry: BaselineEntry | undefined,
	clsBudget: number
): BaselineDelta {
	const baselineViolations = baselineEntry?.violations ?? {};
	const newRules: string[] = [];
	const increasedRules: BaselineDelta["increasedRules"] = [];
	for (const [ruleId, count] of Object.entries(current.violations)) {
		if (!(ruleId in baselineViolations)) {
			newRules.push(ruleId);
			continue;
		}
		const baselineCount = baselineViolations[ruleId] as number;
		if (count > baselineCount) {
			increasedRules.push({ id: ruleId, baselineCount, currentCount: count });
		}
	}
	const clsBudgetUsed = baselineEntry
		? Math.max(clsBudget, baselineEntry.cls + 0.02)
		: clsBudget;
	return {
		newRules,
		increasedRules,
		clsBudgetUsed,
		clsExceeded: current.cls > clsBudgetUsed,
	};
}

/** Sorted keys and stable formatting, so a regenerated baseline diffs cleanly. */
export function serialiseBaseline(baseline: Baseline): string {
	const out: Baseline = {};
	for (const route of Object.keys(baseline).sort()) {
		const entry = baseline[route] as BaselineEntry;
		const violations: Record<string, number> = {};
		for (const rule of Object.keys(entry.violations).sort()) {
			violations[rule] = entry.violations[rule] as number;
		}
		out[route] = { violations, cls: entry.cls };
	}
	return `${JSON.stringify(out, null, 2)}\n`;
}

/**
 * Decides which baseline file (if any) a run should use. Pure given an
 * injectable existence check, so the file-resolution rules are testable
 * without touching the real filesystem.
 */
export function resolveBaselinePath(
	args: { baselinePath?: string; noBaseline: boolean },
	fileExists: (p: string) => boolean
): string | undefined {
	if (args.noBaseline) {
		return;
	}
	if (args.baselinePath) {
		if (!fileExists(args.baselinePath)) {
			throw new Error(`baseline file not found: ${args.baselinePath}`);
		}
		return args.baselinePath;
	}
	return fileExists(DEFAULT_BASELINE_PATH) ? DEFAULT_BASELINE_PATH : undefined;
}

function loadBaseline(args: Args): Baseline {
	const filePath = resolveBaselinePath(args, fs.existsSync);
	if (!filePath) {
		return {};
	}
	return JSON.parse(fs.readFileSync(filePath, "utf8")) as Baseline;
}

/** Rounds to 4 decimal places, so a regenerated baseline does not churn on floating-point noise. */
export function roundCls(cls: number): number {
	return Math.round(cls * 1e4) / 1e4;
}

/** Why the accessibility scan did not run on a page, or null when it did. */
export function axeFailureOf(axe: {
	byImpact: Record<string, number>;
	topRules: string[];
}): string | null {
	return axe.byImpact.error ? (axe.topRules[0] ?? "unknown error") : null;
}

/**
 * Why a page did not load properly (no response, an error status, page
 * errors, or a redirect to any other page), or null when it did. Fields a caller
 * leaves out are not checked.
 */
function loadFailureOf(
	r: Partial<Pick<PageResult, "finalUrl" | "pageErrors" | "status">> & {
		path: string;
	}
): string | null {
	if (r.status !== undefined && (r.status === null || r.status >= 400)) {
		return `status ${r.status ?? "none"}`;
	}
	if (r.pageErrors && r.pageErrors.length > 0) {
		return `${r.pageErrors.length} page error(s)`;
	}
	const { redirectedTo, failReason } = describeRedirect(
		r.path,
		r.finalUrl ?? null
	);
	if (failReason) {
		return failReason;
	}
	return redirectedTo ? `redirected to ${redirectedTo}` : null;
}

/** The path without its query string. */
function pathnameOf(routePath: string): string {
	return routePath.split("?")[0] ?? routePath;
}

/**
 * Folds a run's results into an existing baseline. Refuses (throws) when any
 * result's accessibility scan did not run or its page did not load properly.
 * Only the entries for the pages checked in the run are replaced; every other
 * entry is kept as it was.
 * A page whose exact path already has an entry in the baseline writes to that
 * entry; every other page writes to its route template's entry. When several
 * checked paths share one entry, each rule keeps its highest count and the
 * entry keeps the highest layout shift.
 */
export function mergeBaseline(
	existing: Baseline,
	results: Array<
		Pick<PageResult, "cls" | "path" | "routeTemplate"> &
			Partial<Pick<PageResult, "finalUrl" | "pageErrors" | "status">> & {
				axe: {
					byImpact?: Record<string, number>;
					topRules?: string[];
					violations: Record<string, number>;
				};
			}
	>
): Baseline {
	const failed = results.filter((r) =>
		axeFailureOf({
			byImpact: r.axe.byImpact ?? {},
			topRules: r.axe.topRules ?? [],
		})
	);
	if (failed.length > 0) {
		throw new Error(
			`refusing to write the baseline: the accessibility scan did not run on ${failed.map((r) => r.path).join(", ")}`
		);
	}
	const notLoaded = results.filter((r) => loadFailureOf(r));
	if (notLoaded.length > 0) {
		throw new Error(
			`refusing to write the baseline: the page did not load properly: ${notLoaded.map((r) => `${r.path} (${loadFailureOf(r)})`).join(", ")}`
		);
	}
	const merged: Baseline = { ...existing };
	const replaced = new Set<string>();
	for (const r of results) {
		const pathname = pathnameOf(r.path);
		const key = pathname in existing ? pathname : r.routeTemplate;
		const entry: BaselineEntry = replaced.has(key)
			? (merged[key] as BaselineEntry)
			: { violations: {}, cls: 0 };
		replaced.add(key);
		for (const [rule, count] of Object.entries(r.axe.violations)) {
			entry.violations[rule] = Math.max(entry.violations[rule] ?? 0, count);
		}
		entry.cls = Math.max(entry.cls, roundCls(r.cls));
		merged[key] = entry;
	}
	return merged;
}

export function writeBaselineFile(
	outPath: string,
	results: PageResult[]
): void {
	const existing: Baseline = fs.existsSync(outPath)
		? (JSON.parse(fs.readFileSync(outPath, "utf8")) as Baseline)
		: {};
	fs.writeFileSync(
		outPath,
		serialiseBaseline(mergeBaseline(existing, results))
	);
}

// ============================================
// Redirects
// ============================================

const LOGIN_PATH_RE = /^\/login(?:\/|$)/;

/** Sign-in pages that send a signed-in visitor away, so they are checked in a context with no session. */
export const SIGNED_OUT_ROUTES = [
	"/login",
	"/register",
	"/forgot-password",
	"/reset-password",
	"/auth-error",
];

export function isSignedOutRoute(routePath: string): boolean {
	const pathname = routePath.split("?")[0] ?? routePath;
	return SIGNED_OUT_ROUTES.includes(pathname);
}

export interface RedirectInfo {
	failReason: string | null;
	redirectedTo: string | null;
}

/** Pages checked signed in fail when they end on the sign-in page, whether a real session died or (as in a deliberate test) a signed-out storage state was used. A requested sign-in page that stays where it was asked for is not a redirect. */
export function describeRedirect(
	requestedPath: string,
	finalUrl: string | null
): RedirectInfo {
	if (!finalUrl) {
		return { redirectedTo: null, failReason: null };
	}
	let finalPathname: string;
	let finalPath: string;
	try {
		const u = new URL(finalUrl);
		finalPathname = u.pathname;
		finalPath = `${u.pathname}${u.search}`;
	} catch {
		return { redirectedTo: null, failReason: null };
	}
	const requestedPathname = requestedPath.split("?")[0] ?? requestedPath;
	const redirectedTo = finalPathname !== requestedPathname ? finalPath : null;
	const failReason =
		LOGIN_PATH_RE.test(finalPathname) && finalPathname !== requestedPathname
			? "redirected to sign-in"
			: null;
	return { redirectedTo, failReason };
}

// ============================================
// Per-page checks
// ============================================

function injectClsObserver() {
	(window as unknown as { __clsValue: number }).__clsValue = 0;
	try {
		const observer = new PerformanceObserver((list) => {
			for (const entry of list.getEntries() as (PerformanceEntry & {
				hadRecentInput: boolean;
				value: number;
			})[]) {
				if (!entry.hadRecentInput) {
					(window as unknown as { __clsValue: number }).__clsValue +=
						entry.value;
				}
			}
		});
		observer.observe({ type: "layout-shift", buffered: true });
	} catch {
		// layout-shift not supported in this engine; cls stays 0
	}
}

interface AxeSummary {
	byImpact: Record<string, number>;
	/** serious+critical failing-element count per rule id, for reporting only; the baseline does not use it */
	nodeCounts: Record<string, number>;
	topRules: string[];
	/** serious+critical count of kinds of failing element per rule id — what the baseline compares against */
	violations: Record<string, number>;
}

interface AxeNode {
	/** the per-check results; colour contrast keeps its colours in their `data` */
	any?: Array<{ data?: unknown }>;
	/** outer HTML of the failing element, as axe reports it */
	html?: string;
	/** selector path to the element; an element in an iframe has more than one entry, and one in a shadow root has an entry that is itself an array */
	target?: unknown[];
}

interface AxeRunResults {
	violations: Array<{
		id: string;
		impact?: string;
		nodes: AxeNode[];
	}>;
}

const OPENING_TAG_RE = /^<\s*([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>?/;
const ROLE_ATTR_RE = /(?:^|\s)role\s*=\s*"([^"]*)"/;
const CLASS_ATTR_RE = /(?:^|\s)class\s*=\s*"([^"]*)"/;
const WHITESPACE_RE = /\s+/;

function contrastKind(node: AxeNode): string {
	for (const check of node.any ?? []) {
		const data = check.data as
			| {
					bgColor?: unknown;
					expectedContrastRatio?: unknown;
					fgColor?: unknown;
			  }
			| undefined;
		if (data && typeof data === "object" && "fgColor" in data) {
			const large = String(data.expectedContrastRatio) === "3:1";
			return `fg=${String(data.fgColor)} bg=${String(data.bgColor)} large=${large}`;
		}
	}
	return "contrast-unknown";
}

/**
 * Names the kind of element a violation is on, so repeated elements of one
 * kind count once. Colour contrast is keyed by its foreground colour,
 * background colour and large-text flag; every other rule by the tag, role
 * and sorted class list in the element's opening tag. The page check first
 * replaces each node's html with the element's full opening tag (axe
 * truncates long attribute values); only elements inside an iframe or shadow
 * root keep axe's html, so their class lists may be cut to 20 characters.
 */
export function violationKind(ruleId: string, node: AxeNode): string {
	if (ruleId === "color-contrast") {
		return contrastKind(node);
	}
	const html = typeof node?.html === "string" ? node.html : "";
	const match = html.match(OPENING_TAG_RE);
	if (!match) {
		return "unknown";
	}
	const attributes = match[2] ?? "";
	const role = attributes.match(ROLE_ATTR_RE)?.[1] ?? "";
	const classes = (attributes.match(CLASS_ATTR_RE)?.[1] ?? "")
		.split(WHITESPACE_RE)
		.filter(Boolean)
		.sort()
		.join(" ");
	return `${(match[1] ?? "").toLowerCase()}|${role}|${classes}`;
}

/** Pure tally half of the axe check: turns raw violations into the summary the baseline compares against. */
export function summariseAxeViolations(
	violations: AxeRunResults["violations"]
): AxeSummary {
	const byImpact: Record<string, number> = {};
	const ruleCounts = new Map<string, number>();
	const kindsByRule = new Map<string, Set<string>>();
	const nodeCounts: Record<string, number> = {};
	for (const violation of violations) {
		const impact = violation.impact ?? "unknown";
		byImpact[impact] = (byImpact[impact] ?? 0) + 1;
		ruleCounts.set(
			violation.id,
			(ruleCounts.get(violation.id) ?? 0) + violation.nodes.length
		);
		if (impact === "serious" || impact === "critical") {
			nodeCounts[violation.id] =
				(nodeCounts[violation.id] ?? 0) + violation.nodes.length;
			const kinds = kindsByRule.get(violation.id) ?? new Set<string>();
			for (const node of violation.nodes) {
				kinds.add(violationKind(violation.id, node));
			}
			kindsByRule.set(violation.id, kinds);
		}
	}
	const seriousOrCritical: Record<string, number> = {};
	for (const [id, kinds] of kindsByRule) {
		seriousOrCritical[id] = kinds.size;
	}
	const topRules = [...ruleCounts.entries()]
		.sort((a, b) => b[1] - a[1])
		.slice(0, 5)
		.map(([id]) => id);
	return { byImpact, topRules, violations: seriousOrCritical, nodeCounts };
}

async function runAxe(page: Page): Promise<AxeSummary> {
	try {
		await page.addScriptTag({ path: AXE_SCRIPT_PATH });
		const results = await page.evaluate<AxeRunResults>(async () => {
			const axeResults = await (
				window as unknown as { axe: { run: () => Promise<AxeRunResults> } }
			).axe.run();
			// axe cuts each attribute value to 20 characters on elements with long
			// attributes, so swap in the element's full opening tag where the
			// target is a single selector string in this document. An element in an
			// iframe or shadow root has a longer or nested-array target and keeps
			// axe's own html.
			// (No named inner functions here: this body is serialised into the page,
			// and a compiler-inserted helper name would not exist there.)
			for (const violation of axeResults.violations ?? []) {
				for (const n of violation.nodes) {
					try {
						const el =
							n.target?.length === 1 && typeof n.target[0] === "string"
								? document.querySelector(n.target[0])
								: null;
						if (el) {
							n.html = (el.cloneNode(false) as Element).outerHTML;
						}
					} catch {
						// invalid selector: keep axe's own html
					}
				}
			}
			return axeResults;
		});
		return summariseAxeViolations(results.violations ?? []);
	} catch (err) {
		return {
			byImpact: { error: 1 },
			topRules: [
				`axe-injection-failed: ${err instanceof Error ? err.message : String(err)}`,
			],
			violations: {},
			nodeCounts: {},
		};
	}
}

const PLACEHOLDER_ESCAPE_RE = /[.*+?^${}()|[\]\\]/g;
const WORDY_PATTERN_RE = /^[\w\s]+$/;

/** Pure text-matching half of the placeholder check — no DOM access. */
export function matchPlaceholders(text: string): string[] {
	const hits: string[] = [];
	for (const pattern of PLACEHOLDER_PATTERNS) {
		const escaped = pattern.replace(PLACEHOLDER_ESCAPE_RE, "\\$&");
		const isWordy = WORDY_PATTERN_RE.test(pattern);
		const re = isWordy ? new RegExp(`\\b${escaped}\\b`) : new RegExp(escaped);
		if (re.test(text)) {
			hits.push(pattern);
		}
	}
	return hits;
}

async function findPlaceholders(page: Page): Promise<string[]> {
	// Walk the live, attached body rather than a detached clone: a detached
	// clone has no layout box, so `innerText` on it silently returns "" and
	// falls back to `textContent`, which — unlike `innerText` — also pulls in
	// the raw contents of <script> tags. Next.js embeds its React Server
	// Components payload as inline JSON containing the literal token
	// "$undefined", which a naive textContent scan matches as "undefined".
	const text = await page.evaluate(() => {
		const SKIP_TAGS = new Set(["PRE", "CODE", "SCRIPT", "STYLE"]);
		const walker = document.createTreeWalker(
			document.body,
			NodeFilter.SHOW_TEXT,
			{
				acceptNode(node: Node) {
					let el = node.parentElement;
					while (el) {
						if (SKIP_TAGS.has(el.tagName)) {
							return NodeFilter.FILTER_REJECT;
						}
						el = el.parentElement;
					}
					return NodeFilter.FILTER_ACCEPT;
				},
			}
		);
		let out = "";
		let node = walker.nextNode();
		while (node) {
			out += `${node.textContent ?? ""} `;
			node = walker.nextNode();
		}
		return out;
	});
	return matchPlaceholders(text);
}

export interface PageResult {
	axe: AxeSummary;
	baselineDelta: {
		clsBudgetUsed: number;
		increasedRules: BaselineDelta["increasedRules"];
		newRules: string[];
	};
	cls: number;
	consoleErrors: string[];
	failReasons: string[];
	finalUrl: string | null;
	pageErrors: string[];
	pass: boolean;
	path: string;
	placeholderHits: string[];
	redirectedTo: string | null;
	routeTemplate: string;
	status: number | null;
}

interface FailReasonEntry {
	/** which --only category this reason belongs to */
	category: CheckCategory;
	/** whether this reason applies, already evaluated (no branching in the loop below) */
	condition: boolean;
	/** built lazily so a false condition never touches its inputs (e.g. redirectFailReason may be null) */
	message: () => string;
}

/** One row per possible failure reason; buildFailReasons below just filters and formats. */
function listFailReasonEntries(input: {
	axeFailure?: string | null;
	cls: number;
	delta: BaselineDelta;
	pageErrorCount: number;
	placeholderHits: string[];
	redirectFailReason: string | null;
	status: number | null;
}): FailReasonEntry[] {
	return [
		{
			category: "status",
			condition: input.status === null || input.status >= 400,
			message: () => `status ${input.status ?? "none"}`,
		},
		{
			category: "errors",
			condition: input.pageErrorCount > 0,
			message: () => `${input.pageErrorCount} page error(s)`,
		},
		{
			category: "errors",
			condition: Boolean(input.redirectFailReason),
			message: () => input.redirectFailReason as string,
		},
		{
			category: "cls",
			condition: input.delta.clsExceeded,
			message: () =>
				`cls ${input.cls.toFixed(3)} over budget ${input.delta.clsBudgetUsed.toFixed(3)}`,
		},
		{
			category: "a11y",
			condition: Boolean(input.axeFailure),
			message: () => `accessibility scan did not run: ${input.axeFailure}`,
		},
		{
			category: "a11y",
			condition: input.delta.newRules.length > 0,
			message: () =>
				`new accessibility rule(s): ${input.delta.newRules.join(", ")}`,
		},
		{
			category: "a11y",
			condition: input.delta.increasedRules.length > 0,
			message: () =>
				`accessibility rule(s) increased: ${input.delta.increasedRules
					.map((r) => `${r.id} ${r.baselineCount}->${r.currentCount}`)
					.join(", ")}`,
		},
		{
			category: "placeholders",
			condition: input.placeholderHits.length > 0,
			message: () => `placeholder text: ${input.placeholderHits.join(", ")}`,
		},
	];
}

/**
 * Pure assembly of a page's failure reasons from its already-computed checks.
 * `only`, when given, restricts which categories can appear here at all —
 * the rest of a page's result (axe, cls, placeholderHits, ...) is unaffected,
 * so an excluded category's findings are still measured and reported there,
 * just not counted towards `pass`.
 */
export function buildFailReasons(input: {
	axeFailure?: string | null;
	cls: number;
	delta: BaselineDelta;
	only?: Set<CheckCategory>;
	pageErrorCount: number;
	placeholderHits: string[];
	redirectFailReason: string | null;
	status: number | null;
}): string[] {
	const include = (category: CheckCategory) =>
		!input.only || input.only.has(category);
	const failReasons: string[] = [];
	for (const entry of listFailReasonEntries(input)) {
		if (entry.condition && include(entry.category)) {
			failReasons.push(entry.message());
		}
	}
	return failReasons;
}

export async function checkPage(
	context: BrowserContext,
	routePath: string,
	clsBudget: number,
	baseline: Baseline,
	routeTemplate: string,
	only?: Set<CheckCategory>
): Promise<PageResult> {
	const page = await context.newPage();
	const pageErrors: string[] = [];
	const consoleErrors: string[] = [];
	page.on("pageerror", (err) => pageErrors.push(err.message));
	page.on("console", (msg) => {
		if (msg.type() === "error") {
			consoleErrors.push(msg.text());
		}
	});

	let status: number | null = null;
	let finalUrl: string | null = null;
	try {
		// "load", not "networkidle": a page holding an open SSE connection
		// (case canvas) never goes network-idle, and would time out here.
		const response = await page.goto(routePath, { waitUntil: "load" });
		status = response ? response.status() : null;
		finalUrl = page.url();
		await page.waitForTimeout(750); // let late layout shifts land before reading CLS
	} catch (err) {
		pageErrors.push(
			`navigation failed: ${err instanceof Error ? err.message : String(err)}`
		);
		try {
			finalUrl = page.url();
		} catch {
			// page may already be gone
		}
	}

	let cls = 0;
	try {
		cls = await page.evaluate(
			() => (window as unknown as { __clsValue?: number }).__clsValue ?? 0
		);
	} catch {
		// page may have navigated away or crashed; already reported as a page error
	}

	const axe = await runAxe(page);
	const placeholderHits = await findPlaceholders(page);

	await page.close();

	const { redirectedTo, failReason: redirectFailReason } = describeRedirect(
		routePath,
		finalUrl
	);
	const delta = compareToBaseline(
		{ violations: axe.violations, cls },
		baseline[pathnameOf(routePath)] ?? baseline[routeTemplate],
		clsBudget
	);
	const failReasons = buildFailReasons({
		axeFailure: axeFailureOf(axe),
		status,
		pageErrorCount: pageErrors.length,
		redirectFailReason,
		cls,
		delta,
		placeholderHits,
		only,
	});

	return {
		path: routePath,
		routeTemplate,
		status,
		finalUrl,
		redirectedTo,
		pageErrors,
		consoleErrors,
		cls,
		axe,
		placeholderHits,
		pass: failReasons.length === 0,
		failReasons,
		baselineDelta: {
			newRules: delta.newRules,
			increasedRules: delta.increasedRules,
			clsBudgetUsed: delta.clsBudgetUsed,
		},
	};
}

export function checkThrewResult(
	routePath: string,
	routeTemplate: string,
	clsBudget: number,
	err: unknown
): PageResult {
	return {
		path: routePath,
		routeTemplate,
		status: null,
		finalUrl: null,
		redirectedTo: null,
		pageErrors: [],
		consoleErrors: [],
		cls: 0,
		axe: {
			byImpact: { error: 1 },
			topRules: ["check threw before the accessibility scan"],
			violations: {},
			nodeCounts: {},
		},
		placeholderHits: [],
		pass: false,
		failReasons: [
			`check threw: ${err instanceof Error ? err.message : String(err)}`,
		],
		baselineDelta: {
			newRules: [],
			increasedRules: [],
			clsBudgetUsed: clsBudget,
		},
	};
}

// ============================================
// Main
// ============================================

/** One clear, consistent message for every sign-in failure path. */
export function signInFailureMessage(detail: string): string {
	return `sign-in failed: check SEED_USER_PASSWORD or --storage-state (${detail})`;
}

/** Attempts the form sign-in, returning the failure detail rather than throwing. */
async function trySignIn(page: Page, password: string): Promise<string | null> {
	try {
		await signIn(page, "chris", password);
		return null;
	} catch (err) {
		return err instanceof Error ? err.message : String(err);
	}
}

/**
 * Signs in as the seed user unless a storage state was supplied. Reports its
 * own failure with one clear message and returns false rather than throwing,
 * so the caller can close the browser before exiting.
 */
async function ensureSignedIn(
	context: BrowserContext,
	storageState: string | undefined
): Promise<boolean> {
	if (storageState) {
		return true;
	}
	const password = process.env.SEED_USER_PASSWORD;
	if (!password) {
		console.error(signInFailureMessage("SEED_USER_PASSWORD is not set"));
		return false;
	}
	const loginPage = await context.newPage();
	const failure = await trySignIn(loginPage, password);
	if (failure) {
		console.error(signInFailureMessage(failure));
		return false;
	}
	await loginPage.close();
	return true;
}

/** Runs every page's check, isolating one page's exception as that page's failure. */
async function runChecks(
	contexts: { signedIn: BrowserContext; signedOut: BrowserContext },
	toCheck: string[],
	clsBudget: number,
	baseline: Baseline,
	only?: Set<CheckCategory>
): Promise<PageResult[]> {
	await contexts.signedIn.addInitScript(injectClsObserver);
	await contexts.signedOut.addInitScript(injectClsObserver);
	const known = getKnownRoutes();
	const results: PageResult[] = [];
	for (const routePath of toCheck) {
		const routeTemplate = matchRouteTemplate(
			routePath,
			known.templates,
			known.catchAll
		);
		const context = isSignedOutRoute(routePath)
			? contexts.signedOut
			: contexts.signedIn;
		let result: PageResult;
		try {
			result = await checkPage(
				context,
				routePath,
				clsBudget,
				baseline,
				routeTemplate,
				only
			);
		} catch (err) {
			result = checkThrewResult(routePath, routeTemplate, clsBudget, err);
		}
		results.push(result);
		console.log(JSON.stringify(result));
	}
	return results;
}

/** Prints skipped routes, optionally writes the baseline and JSON output, and sets the exit code. */
export function reportResults(
	results: PageResult[],
	skipped: SkippedRoute[],
	args: Args
): void {
	for (const s of skipped) {
		console.log(
			JSON.stringify({ path: s.path, skipped: true, reason: s.reason })
		);
	}

	let writeFailed = false;
	if (args.writeBaseline) {
		try {
			writeBaselineFile(args.baselinePath ?? DEFAULT_BASELINE_PATH, results);
		} catch (err) {
			console.error(err instanceof Error ? err.message : String(err));
			writeFailed = true;
		}
	}

	if (args.jsonOut) {
		fs.writeFileSync(
			args.jsonOut,
			JSON.stringify({ results, skipped }, null, 2)
		);
	}

	const passCount = results.filter((r) => r.pass).length;
	const failCount = results.length - passCount;
	console.log(
		`PAGES pass=${passCount} fail=${failCount} skipped=${skipped.length}`
	);
	if (results.some((r) => r.consoleErrors.length > 0)) {
		console.log(
			"(console errors are reported per-page above but do not fail a page)"
		);
	}

	process.exitCode = failCount > 0 || writeFailed ? 1 : 0;
}

async function main() {
	const args = parseArgs(process.argv.slice(2));

	let toCheck: string[];
	const skipped: SkippedRoute[] = [];
	if (args.all) {
		const discovered = await discoverAllPaths();
		toCheck = [...new Set([...discovered.toCheck, ...args.paths])];
		skipped.push(...discovered.skipped);
	} else {
		toCheck = args.paths;
	}

	const baseline = loadBaseline(args);

	const browser = await chromium.launch({ headless: true });
	// No trace, no video, no screenshots — this context never writes a typed
	// value anywhere, and nothing here uses the Playwright test runner, so no
	// HTML report is produced either.
	let results: PageResult[] = [];
	try {
		const context = args.storageState
			? await browser.newContext({
					baseURL: args.baseUrl,
					storageState: args.storageState,
				})
			: await browser.newContext({ baseURL: args.baseUrl });

		const signedIn = await ensureSignedIn(context, args.storageState);
		if (!signedIn) {
			process.exitCode = 1;
			return;
		}

		const signedOut = await browser.newContext({ baseURL: args.baseUrl });
		results = await runChecks(
			{ signedIn: context, signedOut },
			toCheck,
			args.clsBudget,
			baseline,
			args.only
		);
	} finally {
		await browser.close();
	}

	reportResults(results, skipped, args);
}

// ESM entry-point guard — runs main() when invoked directly (tsx) but
// not when a unit test imports this module for its pure functions. Compares
// against a file URL built with pathToFileURL rather than a template string,
// since a path containing a space is not a valid URL when interpolated raw.
if (
	process.argv[1] !== undefined &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	main().catch((err) => {
		console.error(err);
		process.exitCode = 1;
	});
}
