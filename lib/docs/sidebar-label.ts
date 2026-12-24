import type { Item } from "fumadocs-core/page-tree";
import type {
	ContentStorage,
	PageTreeBuilderContext,
} from "fumadocs-core/source";

/**
 * Names a documentation page by its `sidebar_label`, where it has one, in the
 * menu and everywhere else the page tree is read. Other pages keep their title.
 */
export const sidebarLabelTransformer = {
	// Generic in the storage type, so that a loader of any source accepts it.
	file<Storage extends ContentStorage>(
		this: PageTreeBuilderContext<Storage>,
		node: Item,
		filePath?: string
	): Item {
		if (!filePath) {
			return node;
		}

		const file = this.storage.read(filePath);
		if (file?.format !== "page" || !("sidebar_label" in file.data)) {
			return node;
		}

		const label = file.data.sidebar_label;
		return typeof label === "string" && label ? { ...node, name: label } : node;
	},
};
