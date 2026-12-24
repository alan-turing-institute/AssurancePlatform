/**
 * The `tea.health` plugin's UI registration: registers
 * `HealthBadge` into `elementBadgeSlot`, `HealthPanel` into
 * `elementPanelSlot` and the appearance provider into `elementAppearanceSlot`.
 * The registry's contract (`lib/plugins/slots/
 * registry.ts`) requires this to happen once, at import time — never
 * per-request — which is why `registerHealthPlugin()` both runs immediately
 * below AND is exported: a real bootstrap import gets the module-load side
 * effect for free, while tests call it explicitly after
 * `elementBadgeSlot.resetForTests()` / `elementPanelSlot.resetForTests()`.
 *
 * `lib/plugins/bootstrap.ts` imports this module, which registers the plugin
 * in the running app.
 *
 * Bootstrap safety: `SlotRegistry.register()` throws on a bad registration
 * (unknown plugin id, undeclared surface) by design — a programming error in
 * first-party code, not user input. A throw here must not white-screen the
 * whole bundle, so the calls are wrapped defensively: catch, log, degrade to
 * "unregistered" (the badge/panel simply never appear — the same observable
 * behaviour as the plugin being disabled).
 */

import { Activity } from "lucide-react";
import { logger } from "@/lib/logger";
import {
	casePanelSlot,
	elementAppearanceSlot,
	elementBadgeSlot,
	elementPanelSlot,
} from "@/lib/plugins/slots";
import { EvidenceHealthPanel } from "./evidence-health-panel";
import { useHealthAppearance } from "./health-appearance";
import { HealthBadge } from "./health-badge";
import { HealthPanel } from "./health-panel";

const PLUGIN_ID = "tea.health";

/**
 * The appearance slot is registered on its own, so a failure here cannot take
 * the badge and the panels with it: without it the canvas draws a live node as
 * plain evidence and everything else keeps working.
 */
function registerAppearance(): void {
	try {
		elementAppearanceSlot.register({
			pluginId: PLUGIN_ID,
			useAppearance: useHealthAppearance,
		});
	} catch (error) {
		logger.error(
			"[tea.health] UI slot registration failed — live evidence nodes will draw as plain evidence",
			{ error }
		);
	}
}

export function registerHealthPlugin(): void {
	registerAppearance();
	try {
		elementBadgeSlot.register({
			pluginId: PLUGIN_ID,
			Component: HealthBadge,
		});
		elementPanelSlot.register({
			pluginId: PLUGIN_ID,
			tabId: PLUGIN_ID,
			label: "Evidence",
			wide: true,
			Component: HealthPanel,
		});
		casePanelSlot.register({
			pluginId: PLUGIN_ID,
			panelId: PLUGIN_ID,
			label: "Evidence health",
			icon: Activity,
			Component: EvidenceHealthPanel,
		});
	} catch (error) {
		logger.error(
			"[tea.health] UI slot registration failed — badge/panel will not render",
			{ error }
		);
	}
}

registerHealthPlugin();
