import { HttpResponse, http } from "msw";
import type { Node } from "reactflow";
import { describe, expect, it } from "vitest";
import type { PluginSettingsListItem } from "@/lib/schemas/plugin";
import { server } from "@/src/__tests__/mocks/server";
import { render, screen } from "@/src/__tests__/utils/test-utils";
import useStore from "@/store/store";
import NodeEditDialog from "../node-edit-dialog";

const CLAIM: Node = {
	id: "7",
	type: "property",
	position: { x: 0, y: 0 },
	data: { id: 7, name: "P1", description: "Separation holds" },
};

function renderClaimAs(permissions: string): void {
	useStore.setState({
		assuranceCase: {
			id: "case-1",
			name: "Test Case",
			type: "assurance-case",
			permissions,
			createdDate: new Date().toISOString(),
			comments: [],
		},
	});
	server.use(
		http.get("/api/user/plugins", () =>
			HttpResponse.json({ plugins: [] satisfies PluginSettingsListItem[] })
		)
	);
	render(
		<NodeEditDialog
			node={CLAIM}
			nodeType="property"
			onOpenChange={() => {
				// no-op: the dialog stays open for these assertions
			}}
			open={true}
		/>,
		{ withProviders: false }
	);
}

const findStatusList = () =>
	screen.findByRole("combobox", { name: "Assertion status" });

describe("NodeEditDialog — assertion status by case permission", () => {
	it.each([
		"view",
		"comment",
	])('permissions "%s" disables the status list', async (permissions) => {
		renderClaimAs(permissions);

		expect(await findStatusList()).toBeDisabled();
	});

	it.each([
		"edit",
		"manage",
	])('permissions "%s" leaves the status list enabled', async (permissions) => {
		renderClaimAs(permissions);

		expect(await findStatusList()).toBeEnabled();
	});
});
