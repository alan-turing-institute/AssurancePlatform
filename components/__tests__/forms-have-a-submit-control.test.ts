import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "../..");
const FOLDERS = ["app", "components", "lib"];
const TEST_FILE = /(^|\/)__tests__\/|\.(test|spec)\.tsx$/;

type Tag = ts.JsxOpeningElement | ts.JsxSelfClosingElement;

function sourceFiles(): string[] {
	return FOLDERS.flatMap((folder) =>
		readdirSync(join(ROOT, folder), { recursive: true, encoding: "utf8" })
			.map((file) => `${folder}/${file}`)
			.filter((file) => file.endsWith(".tsx") && !TEST_FILE.test(file))
	);
}

/** The text of a string attribute, or the source of its `{…}` expression. */
function attribute(tag: Tag, name: string): string | undefined {
	for (const property of tag.attributes.properties) {
		if (
			ts.isJsxAttribute(property) &&
			property.name.getText() === name &&
			property.initializer
		) {
			const value = ts.isJsxExpression(property.initializer)
				? property.initializer.expression
				: property.initializer;
			if (!value) {
				return;
			}
			return ts.isStringLiteralLike(value)
				? value.text
				: `{${value.getText()}}`;
		}
	}
}

function tagsWithin(node: ts.Node): Tag[] {
	const tags: Tag[] = [];
	const visit = (child: ts.Node) => {
		if (ts.isJsxOpeningElement(child) || ts.isJsxSelfClosingElement(child)) {
			tags.push(child);
		}
		ts.forEachChild(child, visit);
	};
	visit(node);
	return tags;
}

const isSubmit = (tag: Tag) => attribute(tag, "type") === "submit";

function checkForms(file: string) {
	const source = ts.createSourceFile(
		file,
		readFileSync(join(ROOT, file), "utf8"),
		ts.ScriptTarget.Latest,
		true,
		ts.ScriptKind.TSX
	);
	const tags = tagsWithin(source);
	const forms = tags.filter((tag) => tag.tagName.getText() === "form");

	const without = forms.filter((form) => {
		const element = ts.isJsxOpeningElement(form) ? form.parent : form;
		const id = attribute(form, "id");
		const pointsHere = (tag: Tag) =>
			id !== undefined && attribute(tag, "form") === id;
		return !(
			tagsWithin(element).some(isSubmit) ||
			tags.some((tag) => isSubmit(tag) && pointsHere(tag))
		);
	});

	return {
		found: forms.length,
		without: without.map((form) => {
			const { line } = source.getLineAndCharacterOfPosition(form.getStart());
			return `${file}:${line + 1}`;
		}),
	};
}

describe("forms", () => {
	it("each has a control that submits it", () => {
		const results = sourceFiles().map(checkForms);
		const formsFound = results.reduce((sum, result) => sum + result.found, 0);
		const formsWithoutSubmit = results.flatMap((result) => result.without);

		expect(formsFound).toBeGreaterThan(0);
		expect(
			formsWithoutSubmit,
			'This form has no control with type="submit" in its own file. A Button does not submit unless it says so.'
		).toEqual([]);
	});
});
