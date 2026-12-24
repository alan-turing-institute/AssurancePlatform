import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";

// The documentation plug-in only wraps the config; the redirects under test
// belong to the config itself, so the wrapper is replaced by the identity.
vi.mock("fumadocs-mdx/next", () => ({
	createMDX: () => (config: unknown) => config,
}));

interface Redirect {
	destination: string;
	permanent: boolean;
	source: string;
}

interface LoadedConfig {
	redirects: () => Promise<Redirect[]>;
}

const CONTENT_DIR = path.resolve(import.meta.dirname, "../../content");
const DOCS_PREFIX = "/docs/";

/** The addresses of the folders under `content/` that have no index page. */
const sectionsWithoutIndex = readdirSync(CONTENT_DIR, {
	recursive: true,
	withFileTypes: true,
})
	.filter((entry) => entry.isDirectory())
	.map((entry) => path.join(entry.parentPath, entry.name))
	.filter((folder) => !existsSync(path.join(folder, "index.mdx")))
	.map(
		(folder) =>
			`${DOCS_PREFIX}${path.relative(CONTENT_DIR, folder).split(path.sep).join("/")}`
	);

function pageExists(address: string): boolean {
	if (!address.startsWith(DOCS_PREFIX)) {
		return false;
	}
	const slug = address.slice(DOCS_PREFIX.length);
	return [`${slug}.mdx`, `${slug}/index.mdx`].some((file) =>
		existsSync(path.join(CONTENT_DIR, file))
	);
}

let redirects: Redirect[] = [];

beforeAll(async () => {
	const configPath = "../../next.config.mjs";
	const loaded = (await import(/* @vite-ignore */ configPath)) as {
		default: LoadedConfig;
	};
	redirects = await loaded.default.redirects();
});

describe("documentation section addresses", () => {
	it.each(
		sectionsWithoutIndex
	)("sends %s, which has no index page, to a page that exists", (address) => {
		const redirect = redirects.find((entry) => entry.source === address);

		expect(redirect).toBeDefined();
		expect(pageExists(redirect?.destination ?? "")).toBe(true);
	});

	// Browsers keep a permanent redirect, which would outlast a later page.
	it.each(
		sectionsWithoutIndex
	)("does not redirect %s, which has no index page, permanently", (address) => {
		const redirect = redirects.find((entry) => entry.source === address);

		expect(redirect?.permanent).toBe(false);
	});

	// A redirect runs before the page is looked up, so it would hide the page.
	it("redirects no address that has a page of its own", () => {
		const hidden = redirects
			.map((entry) => entry.source)
			.filter((source) => pageExists(source));

		expect(hidden).toStrictEqual([]);
	});
});
