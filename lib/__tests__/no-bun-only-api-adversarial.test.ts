import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Lints probe files against the repository's own lint scope and plugin
 * overrides, in a temporary folder outside the checkout, so nothing is written
 * into a source folder. Biome's stdin mode prints no diagnostics at all, so it
 * cannot be used. Only the file scope and the plugin overrides are copied;
 * every built-in rule is off, so the only diagnostics are the plugins'.
 */

const REPO_ROOT = process.cwd();
const BIOME_BIN = path.join(REPO_ROOT, "node_modules", ".bin", "biome");
const RULE_MESSAGE = "Bun-only API in application code";
const DIAGNOSTIC_LINE = /^::error [^:]*file=([^,]+),.*::(.*)$/;

interface PluginOverride {
	includes?: string[];
	plugins?: string[];
}

interface RepoBiomeConfig {
	files?: { includes?: string[] };
	overrides?: PluginOverride[];
}

function pluginOnlyConfig(): object {
	const repo = JSON.parse(
		readFileSync(path.join(REPO_ROOT, "biome.json"), "utf8")
	) as RepoBiomeConfig;
	const overrides = (repo.overrides ?? [])
		.filter((override) => (override.plugins ?? []).length > 0)
		.map((override) => ({
			includes: override.includes,
			plugins: (override.plugins ?? []).map((plugin) =>
				path.resolve(REPO_ROOT, plugin)
			),
		}));
	// The repository extends Ultracite's configuration, whose file scope is
	// every file ("**"); the repository's own list only adds exclusions to it.
	const exclusions = (repo.files?.includes ?? []).filter((glob) =>
		glob.startsWith("!")
	);
	return {
		vcs: { enabled: false },
		files: { includes: ["**", ...exclusions] },
		formatter: { enabled: false },
		assist: { enabled: false },
		linter: { enabled: true, rules: { recommended: false } },
		overrides,
	};
}

const BUN_GLOBAL = 'export const file = Bun.file("data.json");\n';

const APP_LOCATIONS = [
	"app/probe/page-helper.ts",
	"actions/probe.ts",
	"components/probe/widget.tsx",
	"config/probe.ts",
	"hooks/use-probe.ts",
	"lib/probe/helper.ts",
	"providers/probe-provider.tsx",
	"store/probe-store.ts",
	"instrumentation.ts",
	"proxy.ts",
];

const OUT_OF_SCOPE_LOCATIONS = [
	"scripts/probe.ts",
	"e2e/probe.ts",
	"prisma/seed/probe.ts",
	"lib/probe/helper.test.ts",
	"components/probe/widget.test.tsx",
	"lib/probe/__tests__/fixture.ts",
];

const REFUSED_FORMS: Record<string, string> = {
	"lib/forms/member-call.ts":
		'export const server = Bun.serve({ fetch: () => new Response("") });\n',
	"lib/forms/member-read.ts": "export const home = Bun.env.HOME;\n",
	"lib/forms/default-import.ts":
		'import bun from "bun";\nexport const v = bun;\n',
	"lib/forms/named-import.ts":
		'import { $ } from "bun";\nexport const shell = $;\n',
	"lib/forms/colon-named-import.ts":
		'import { Database } from "bun:sqlite";\nexport const db = Database;\n',
	"lib/forms/colon-default-import.ts":
		'import ffi from "bun:ffi";\nexport const f = ffi;\n',
	"lib/forms/bare-colon-import.ts":
		'import "bun:sqlite";\nexport const x = 1;\n',
};

/**
 * Imports of Bun's modules whose import clause is a namespace, or a default
 * name together with named ones.
 */
const NAMESPACE_AND_COMBINED_IMPORTS: Record<string, string> = {
	"lib/forms/namespace-import.ts":
		'import * as bun from "bun";\nexport const v = bun;\n',
	"lib/forms/colon-namespace-import.ts":
		'import * as sqlite from "bun:sqlite";\nexport const s = sqlite;\n',
	"lib/forms/default-and-named-import.ts":
		'import bun, { $ } from "bun";\nexport const v = [bun, $];\n',
};

const ALLOWED_FORMS: Record<string, string> = {
	"lib/allowed/other-object.ts":
		"const Bunny = { file: 1 };\nexport const f = Bunny.file;\n",
	"lib/allowed/property-named-bun.ts":
		"const runtime = { Bun: 1 };\nexport const b = runtime.Bun;\n",
	"lib/allowed/similar-package.ts":
		'import bunyan from "bunyan";\nexport const b = bunyan;\n',
	"lib/allowed/node-builtin.ts":
		'import { readFile } from "node:fs/promises";\nexport const r = readFile;\n',
	"lib/allowed/string-mention.ts":
		'export const name = "Bun.file and bun:sqlite";\n',
};

/** Indirect ways of reaching the Bun global or Bun's modules. */
const INDIRECT_FORMS: Record<string, string> = {
	"lib/indirect/global-this-member.ts":
		'export const f = globalThis.Bun.file("x");\n',
	"lib/indirect/dynamic-import.ts": 'export const m = import("bun:sqlite");\n',
	"lib/indirect/require.ts": 'export const m = require("bun:sqlite");\n',
	"lib/indirect/typeof.ts":
		'export const onBun = typeof Bun !== "undefined";\n',
	"lib/indirect/destructure.ts":
		"const { file } = Bun;\nexport const f = file;\n",
	"lib/indirect/computed-member.ts": 'export const f = Bun["file"];\n',
	"lib/indirect/optional-member.ts": "export const f = Bun?.file;\n",
	"lib/indirect/named-re-export.ts": 'export { serve } from "bun";\n',
	"lib/indirect/star-re-export.ts": 'export * from "bun:sqlite";\n',
	"lib/indirect/bare-import.ts": 'import "bun";\nexport const x = 1;\n',
};

// Not refused by the rule, and not asserted here: `globalThis["Bun"]`,
// `globalThis?.Bun`, passing `Bun` as an argument (`use(Bun)`) and a plain
// assignment to an existing variable (`b = Bun`). The type check rejects all
// four, because no Bun type definitions are loaded for application code.

function allProbes(): Record<string, string> {
	const probes: Record<string, string> = {
		...REFUSED_FORMS,
		...NAMESPACE_AND_COMBINED_IMPORTS,
		...INDIRECT_FORMS,
		...ALLOWED_FORMS,
	};
	for (const location of [...APP_LOCATIONS, ...OUT_OF_SCOPE_LOCATIONS]) {
		probes[location] = BUN_GLOBAL;
	}
	return probes;
}

function writeProbes(root: string, probes: Record<string, string>): void {
	writeFileSync(
		path.join(root, "biome.json"),
		JSON.stringify(pluginOnlyConfig())
	);
	for (const [relative, source] of Object.entries(probes)) {
		mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
		writeFileSync(path.join(root, relative), source);
	}
}

/** The files the rule reported, from Biome's GitHub-annotation output. */
function filesReported(output: string): Set<string> {
	const reported = new Set<string>();
	for (const line of output.split("\n")) {
		const match = DIAGNOSTIC_LINE.exec(line);
		if (match?.[2]?.includes(RULE_MESSAGE)) {
			reported.add(path.normalize(match[1] ?? ""));
		}
	}
	return reported;
}

let root = "";
let reported = new Set<string>();

beforeAll(() => {
	root = mkdtempSync(path.join(os.tmpdir(), "bun-api-rule-"));
	writeProbes(root, allProbes());
	const result = spawnSync(
		BIOME_BIN,
		["lint", "--reporter=github", "--max-diagnostics=none", "."],
		{ cwd: root, encoding: "utf8" }
	);
	if (result.error) {
		throw result.error;
	}
	reported = filesReported(`${result.stdout ?? ""}${result.stderr ?? ""}`);
}, 60_000);

afterAll(() => {
	if (root) {
		rmSync(root, { recursive: true, force: true });
	}
});

describe("the Bun-only API lint rule", () => {
	it.each(APP_LOCATIONS)("refuses the Bun global in %s", (location) => {
		expect(reported.has(path.normalize(location))).toBe(true);
	});

	it.each(OUT_OF_SCOPE_LOCATIONS)("leaves %s alone", (location) => {
		expect(reported.has(path.normalize(location))).toBe(false);
	});

	it.each(Object.keys(REFUSED_FORMS))("refuses the form in %s", (location) => {
		expect(reported.has(path.normalize(location))).toBe(true);
	});

	it.each(
		Object.keys(NAMESPACE_AND_COMBINED_IMPORTS)
	)("refuses the namespace or combined import in %s", (location) => {
		expect(reported.has(path.normalize(location))).toBe(true);
	});

	it.each(
		Object.keys(INDIRECT_FORMS)
	)("refuses the indirect form in %s", (location) => {
		expect(reported.has(path.normalize(location))).toBe(true);
	});

	it.each(
		Object.keys(ALLOWED_FORMS)
	)("does not refuse the code in %s", (location) => {
		expect(reported.has(path.normalize(location))).toBe(false);
	});
});
