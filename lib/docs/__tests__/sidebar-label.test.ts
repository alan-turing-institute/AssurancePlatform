import { loader } from "fumadocs-core/source";
import { describe, expect, it } from "vitest";
import { sidebarLabelTransformer } from "../sidebar-label";

const page = (path: string, data: { title: string; sidebar_label?: string }) =>
	({ type: "page", path, data }) as const;

describe("sidebarLabelTransformer", () => {
	it("names a page by its sidebar label, and by its title without one", () => {
		const source = loader({
			baseUrl: "/docs",
			source: {
				files: [
					page("a.mdx", { title: "A long title", sidebar_label: "Short" }),
					page("b.mdx", { title: "No label" }),
					page("c.mdx", { title: "Empty label", sidebar_label: "" }),
				],
			},
			pageTree: { transformers: [sidebarLabelTransformer] },
		});

		expect(source.getPageTree().children.map((node) => node.name)).toEqual([
			"Short",
			"No label",
			"Empty label",
		]);
	});
});
