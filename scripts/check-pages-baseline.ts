/**
 * check-pages-baseline.ts — the known-problems baseline of check-pages.ts:
 * comparing a page with its entry, and rewriting the file from a run's
 * results, which only pages that loaded and were scanned may do.
 */

import fs from "node:fs";

/**
 * What an entry records for one rule: the kinds of failing element (see
 * violationKind in check-pages.ts). A number is also read, as the most kinds
 * the page may have, whichever they are.
 */
export type KnownFailures = number | string[];

export interface BaselineEntry {
	cls: number;
	violations: Record<string, KnownFailures>;
}

export type Baseline = Record<string, BaselineEntry>;

export interface BaselineDelta {
	clsBudgetUsed: number;
	clsExceeded: boolean;
	increasedRules: Array<{
		baselineCount: number;
		currentCount: number;
		id: string;
		/** kinds the entry does not list; empty when the entry holds a number */
		newKinds: string[];
	}>;
	newRules: string[];
}

/** The parts of a page result that the baseline is written from. */
export interface BaselineRunResult {
	axe: {
		byImpact?: Record<string, number>;
		topRules?: string[];
		violations: Record<string, string[]>;
	};
	cls: number;
	finalUrl?: string | null;
	pageErrors?: string[];
	path: string;
	routeTemplate: string;
	status?: number | null;
}

export interface MergeOptions {
	/** false for an entry that no page can be compared with any more; such entries are dropped */
	isServed?: (key: string) => boolean;
	/** write this run's layout shift even when it is below the recorded figure */
	lowerCls?: boolean;
}

/**
 * Compares one page's current axe failures and CLS to its baseline entry. A
 * route with no entry is treated as zero known violations and the plain budget
 * — the same result --no-baseline gives for every route.
 */
export function compareToBaseline(
	current: { cls: number; violations: Record<string, string[]> },
	baselineEntry: BaselineEntry | undefined,
	clsBudget: number
): BaselineDelta {
	const baselineViolations = baselineEntry?.violations ?? {};
	const newRules: string[] = [];
	const increasedRules: BaselineDelta["increasedRules"] = [];
	for (const [ruleId, kinds] of Object.entries(current.violations)) {
		const known = baselineViolations[ruleId];
		if (known === undefined) {
			newRules.push(ruleId);
			continue;
		}
		const newKinds = Array.isArray(known)
			? kinds.filter((kind) => !known.includes(kind))
			: [];
		const baselineCount = Array.isArray(known) ? known.length : known;
		const increased = Array.isArray(known)
			? newKinds.length > 0
			: kinds.length > known;
		if (increased) {
			increasedRules.push({
				id: ruleId,
				baselineCount,
				currentCount: kinds.length,
				newKinds,
			});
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
		const violations: BaselineEntry["violations"] = {};
		for (const rule of Object.keys(entry.violations).sort()) {
			const known = entry.violations[rule] as KnownFailures;
			violations[rule] = Array.isArray(known) ? [...known].sort() : known;
		}
		out[route] = { violations, cls: entry.cls };
	}
	return `${JSON.stringify(out, null, 2)}\n`;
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

const LOGIN_PATH_RE = /^\/login(?:\/|$)/;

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

/**
 * Why a page did not load properly (no response, an error status, page
 * errors, or a redirect to any other page), or null when it did. Fields a caller
 * leaves out are not checked.
 */
function loadFailureOf(
	r: Pick<BaselineRunResult, "finalUrl" | "pageErrors" | "path" | "status">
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
export function pathnameOf(routePath: string): string {
	return routePath.split("?")[0] ?? routePath;
}

/** Throws when any result's accessibility scan did not run or its page did not load properly. */
function refuseUnusableResults(results: BaselineRunResult[]): void {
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
}

/** Adds one result's kinds and layout shift to `entry`, changing it in place. */
function addResultToEntry(entry: BaselineEntry, r: BaselineRunResult): void {
	for (const [rule, kinds] of Object.entries(r.axe.violations)) {
		const found = (entry.violations[rule] ?? []) as string[];
		entry.violations[rule] = [...new Set([...found, ...kinds])].sort();
	}
	entry.cls = Math.max(entry.cls, roundCls(r.cls));
}

/** Removes from `baseline`, in place, the entries that `isServed` says no page can use. */
function dropUnservedEntries(
	baseline: Baseline,
	isServed: (key: string) => boolean
): void {
	for (const key of Object.keys(baseline)) {
		if (!isServed(key)) {
			delete baseline[key];
		}
	}
}

/**
 * Folds a run's results into an existing baseline. Refuses (throws) when any
 * result is unusable (see refuseUnusableResults).
 * Only the entries for the pages checked in the run are rewritten; every other
 * entry is kept as it was, unless `isServed` says no page can use it.
 * A page whose exact path already has an entry in the baseline writes to that
 * entry; every other page writes to its route template's entry. When several
 * checked paths share one entry, each rule keeps every kind found on any of
 * them and the entry keeps the highest layout shift. A recorded layout shift
 * is only ever raised, unless `lowerCls` is set.
 */
export function mergeBaseline(
	existing: Baseline,
	results: BaselineRunResult[],
	{ isServed, lowerCls }: MergeOptions = {}
): Baseline {
	refuseUnusableResults(results);
	const merged: Baseline = { ...existing };
	const replaced = new Set<string>();
	for (const r of results) {
		const pathname = pathnameOf(r.path);
		const key = pathname in existing ? pathname : r.routeTemplate;
		const entry: BaselineEntry = replaced.has(key)
			? (merged[key] as BaselineEntry)
			: { violations: {}, cls: lowerCls ? 0 : (existing[key]?.cls ?? 0) };
		replaced.add(key);
		addResultToEntry(entry, r);
		merged[key] = entry;
	}
	if (isServed) {
		dropUnservedEntries(merged, isServed);
	}
	return merged;
}

export function writeBaselineFile(
	outPath: string,
	results: BaselineRunResult[],
	options?: MergeOptions
): void {
	const existing: Baseline = fs.existsSync(outPath)
		? (JSON.parse(fs.readFileSync(outPath, "utf8")) as Baseline)
		: {};
	fs.writeFileSync(
		outPath,
		serialiseBaseline(mergeBaseline(existing, results, options))
	);
}
