import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SPEC_PATH = path.resolve(
	import.meta.dirname,
	"../../public/openapi.json"
);

describe("the published API description", () => {
	it("names one server, addressed relative to the site that serves it", () => {
		const spec = JSON.parse(readFileSync(SPEC_PATH, "utf8")) as {
			servers: { url: string }[];
		};
		expect(spec.servers).toHaveLength(1);
		const url = spec.servers[0]?.url ?? "";
		expect(url.startsWith("/")).toBe(true);
		expect(url.startsWith("//")).toBe(false);
		expect(url).not.toContain("://");
	});
});
