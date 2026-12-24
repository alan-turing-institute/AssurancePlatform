/**
 * check-pages-routes.ts — which addresses check-pages.ts --all visits: the page
 * files under app/, their dynamic segments filled from the database, and every
 * documentation page under content/.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

const REPO_ROOT = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	".."
);
export const APP_DIR = path.join(REPO_ROOT, "app");
const CONTENT_DIR = path.join(REPO_ROOT, "content");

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

const DOCS_FILE_RE = /\.mdx?$/;

/** Addresses of the pages under one content folder; names starting "_" are drafts and templates. */
function findDocsPaths(dir: string, address: string): string[] {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		if (entry.name.startsWith("_")) {
			return [];
		}
		if (entry.isDirectory()) {
			return findDocsPaths(
				path.join(dir, entry.name),
				`${address}/${entry.name}`
			);
		}
		// Anything else with a page's extension counts, so a linked file does too.
		if (!DOCS_FILE_RE.test(entry.name)) {
			return [];
		}
		const name = entry.name.replace(DOCS_FILE_RE, "");
		return [name === "index" ? address : `${address}/${name}`];
	});
}

/** Every documentation address, listed from the content files. Throws when there are none. */
export function listDocsPaths(contentDir = CONTENT_DIR): string[] {
	const paths = findDocsPaths(contentDir, "/docs").sort();
	if (paths.length === 0) {
		throw new Error(`no documentation pages found in ${contentDir}`);
	}
	return paths;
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

export interface SkippedRoute {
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
			const { template, params, optionalCatchAll } = toRouteTemplate(file);
			// One page file serves all the documentation.
			if (optionalCatchAll && template === "/docs") {
				toCheck.push(...listDocsPaths());
				continue;
			}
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
