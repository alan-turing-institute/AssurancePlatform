import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	apiReferenceConfiguration,
	OPEN_IN_BUTTON_CLASS,
} from "./configuration";

/**
 * The dist folder of the @scalar/api-reference copy the app loads: the one
 * that @scalar/api-reference-react, which the app imports, resolves.
 */
function scalarDist(): string {
	try {
		const fromApp = createRequire(import.meta.url);
		const reactEntry = fromApp.resolve("@scalar/api-reference-react");
		const fromReact = createRequire(reactEntry);
		return path.dirname(fromReact.resolve("@scalar/api-reference"));
	} catch (error) {
		throw new Error(
			"@scalar/api-reference cannot be resolved through @scalar/api-reference-react",
			{ cause: error }
		);
	}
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
