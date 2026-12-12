import { spawnSync } from "node:child_process";
import { unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../..");
const BIOME = path.join(ROOT, "node_modules/.bin/biome");
const RULE_MESSAGE = "Bun-only API in application code";

/**
 * Lints `source` as a file at `relativePath` in this repository, so the
 * repository's own Biome configuration decides whether the rule applies. The
 * file exists only for the duration of the call.
 */
function lintAs(relativePath: string, source: string): string {
	const file = path.join(ROOT, relativePath);
	writeFileSync(file, source);
	try {
		const run = spawnSync(BIOME, ["lint", file], {
			cwd: ROOT,
			encoding: "utf8",
		});
		return `${run.stdout}${run.stderr}`;
	} finally {
		unlinkSync(file);
	}
}

describe("no-bun-only-api lint rule", () => {
	const unique = `${process.pid}-${Date.now()}`;

	it("refuses the Bun global in application code", () => {
		expect(
			lintAs(
				`lib/bun-rule-probe-${unique}.ts`,
				"export const version = Bun.version;\n"
			)
		).toContain(RULE_MESSAGE);
	});

	it("refuses a bun: import in application code", () => {
		expect(
			lintAs(
				`app/bun-rule-probe-${unique}.ts`,
				'import { Database } from "bun:sqlite";\n\nexport { Database };\n'
			)
		).toContain(RULE_MESSAGE);
	});

	it("leaves scripts alone", () => {
		expect(
			lintAs(
				`scripts/bun-rule-probe-${unique}.ts`,
				"export const version = Bun.version;\n"
			)
		).not.toContain(RULE_MESSAGE);
	});
});
