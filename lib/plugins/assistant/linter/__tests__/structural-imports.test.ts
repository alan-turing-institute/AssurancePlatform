import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const IMPURE = /from "node:(fs|path|os)|require\(|process\.env|fetch\(/;

describe("checkStructure", () => {
	it("imports no filesystem, path or environment access", () => {
		const src = readFileSync(
			join(import.meta.dirname, "..", "structural.ts"),
			"utf8"
		);
		expect(src).not.toMatch(IMPURE);
	});
});
