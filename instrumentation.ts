/**
 * Runs once when the server process starts, before it answers requests.
 * It checks the model address guard (see lib/models/guard-self-check.ts).
 * It does nothing while `next build` runs, in the browser or on the edge runtime.
 */
export async function register(): Promise<void> {
	if (
		process.env.NEXT_RUNTIME !== "nodejs" ||
		process.env.NEXT_PHASE === "phase-production-build"
	) {
		return;
	}
	try {
		const { ensureGuardSelfCheck } = await import(
			"./lib/models/guard-self-check"
		);
		await ensureGuardSelfCheck();
	} catch {
		// The check could not run, so the guard is not trusted.
		const { guardState } = await import("./lib/models/guard-state");
		guardState().disabled = true;
		const { logger } = await import("./lib/logger");
		logger.error(
			"The address guard check could not run, so connections to user-supplied model addresses are switched off."
		);
	}
}
