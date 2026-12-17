import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	apiReferenceConfiguration,
	OPEN_IN_BUTTON_CLASS,
} from "./configuration";

/** The folder of the installed @scalar/api-reference package. */
function scalarDist(): string {
	const store = path.join(process.cwd(), "node_modules/.bun");
	const entry = fs
		.readdirSync(store)
		.find((name) => name.startsWith("@scalar+api-reference@"));
	if (!entry) {
		throw new Error("@scalar/api-reference is not installed");
	}
	return path.join(store, entry, "node_modules/@scalar/api-reference/dist");
}

describe("api reference configuration", () => {
	it("hides the class Scalar still uses for its Open in button", () => {
		const css = apiReferenceConfiguration.customCss;
		expect(css).toContain(`.${OPEN_IN_BUTTON_CLASS}`);
		expect(css).toContain("display: none");

		const button = fs.readFileSync(
			path.join(scalarDist(), "features/operation-actions/OpenInButton.vue.js"),
			"utf8"
		);
		expect(button).toContain(`class: "${OPEN_IN_BUTTON_CLASS} `);
	});

	it("turns the developer toolbar and the Ask AI agent off", () => {
		expect(apiReferenceConfiguration.showDeveloperTools).toBe("never");
		expect(apiReferenceConfiguration.agent).toEqual({ disabled: true });
	});
});
