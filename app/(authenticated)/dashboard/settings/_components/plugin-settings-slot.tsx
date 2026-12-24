import { settingsSectionSlot } from "@/lib/plugins/slots";

/**
 * The `settings-section` extension point — the region within a plugin's row
 * where an enabled plugin contributes its own settings UI (e.g. the Case
 * Assistant's pointer to the AI models settings), wired through the
 * build-time slot registry.
 *
 * Renders nothing when no plugin has registered settings for this row, so it
 * must never leave an empty border or a stray heading behind it.
 *
 * Deliberately does not itself gate on enablement (unlike the canvas slots,
 * which read `use-plugin-enablement.ts`): the caller (`PluginCard`)
 * already has the plugin's effective `enabled` state in scope from
 * `usePluginSettings`, so re-fetching it here would just be a second
 * request answering a question the pane already has the answer to. Gating
 * this slot's visibility on `enabled` is the call site's job —
 * `PluginCard` renders this component only when its own `checked`
 * (`plugin.available && plugin.enabled`) is true, so an unavailable or
 * user-disabled plugin never mounts its settings UI at all.
 */
export function PluginSettingsSlot({ pluginId }: { pluginId: string }) {
	const registrations = settingsSectionSlot
		.list()
		.filter((registration) => registration.pluginId === pluginId);

	if (registrations.length === 0) {
		return null;
	}

	// A plugin registers into this slot at most once in practice — the
	// manifest carries one entry per pluginId, and a second registration for
	// the same plugin would be a bug in that plugin's module, not a case to
	// design a synthetic key around. `pluginId` alone is therefore a stable
	// key for the (expected) single element this renders.
	return (
		<>
			{registrations.map(({ Component }) => (
				<Component key={pluginId} pluginId={pluginId} />
			))}
		</>
	);
}
