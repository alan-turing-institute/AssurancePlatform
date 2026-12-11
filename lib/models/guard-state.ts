/**
 * Whether the address guard may be used, shared by everything that connects to
 * a user-supplied model address. The state lives on `globalThis` because the
 * start-up hook and the route handlers are bundled separately, and each bundle
 * would otherwise get its own copy of a module-level variable.
 */
interface GuardState {
	disabled: boolean;
	/** Set while the start-up check runs and after it, so a request waits for the answer. */
	verdict?: Promise<void>;
}

const STATE_KEY = Symbol.for("tea.models.addressGuardState");

interface Holder {
	[STATE_KEY]?: GuardState;
}

export function guardState(): GuardState {
	const holder = globalThis as Holder;
	holder[STATE_KEY] ??= { disabled: false };
	return holder[STATE_KEY];
}

/** Test seam: forgets any earlier check so the next one runs again. */
export function resetGuardState(): void {
	(globalThis as Holder)[STATE_KEY] = undefined;
}
