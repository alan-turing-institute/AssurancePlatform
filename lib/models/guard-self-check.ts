import type { LookupFunction } from "node:net";
import { logger } from "@/lib/logger";
import { guardState } from "@/lib/models/guard-state";
import {
	createGuardedAgent,
	GuardedFetchError,
} from "@/lib/models/guarded-agent";
import { fetch as undiciFetch } from "@/lib/models/real-undici";

/**
 * The start-up check of the address guard. It makes one connection through the
 * real guard to a name that resolves to the loopback address, which the guard
 * must refuse. A guard that does not refuse it, or a check that cannot finish,
 * switches off every connection to a user-supplied model address for the life
 * of the process and logs one error. The name is answered by a resolver in this
 * file, and a connection that is wrongly let through goes to port 65535 of this
 * machine. When a runtime ignores that resolver, the system resolver is asked
 * for the reserved `.invalid` name, so one DNS query can leave the machine; no
 * request is sent to any other machine.
 */

const CHECK_TIMEOUT_MS = 5000;
/** A port fetch is allowed to use, since it refuses some ports before it connects. */
const PROBE_URL = "https://guard-self-check.invalid:65535/";

const log = logger.child({ component: "model-address-guard" });

interface SelfCheckOverrides {
	/** Replaces the guard's address test, to see what the check does when the guard lets an address through. */
	isBlocked?: (address: string) => boolean;
}

const resolveToLoopback: LookupFunction = (_hostname, options, callback) => {
	if (options.all === true) {
		callback(null, [{ address: "127.0.0.1", family: 4 }]);
	} else {
		callback(null, "127.0.0.1", 4);
	}
};

/** True only when the connection failed because the guard itself refused the address. */
async function guardRefusesLoopback(
	overrides: SelfCheckOverrides
): Promise<boolean> {
	const agent = createGuardedAgent(resolveToLoopback, overrides.isBlocked);
	const timeout = AbortSignal.timeout(CHECK_TIMEOUT_MS);
	try {
		const response = await undiciFetch(PROBE_URL, {
			dispatcher: agent,
			redirect: "error",
			signal: timeout,
		} as never);
		await response.body?.cancel().catch(() => undefined);
		return false;
	} catch (error) {
		let current: unknown = error;
		for (let depth = 0; current instanceof Error && depth < 5; depth += 1) {
			if (current instanceof GuardedFetchError) {
				return current.code === "blocked-address";
			}
			current = current.cause;
		}
		return false;
	} finally {
		agent.destroy().catch(() => undefined);
	}
}

/**
 * The probe's result, or false when it has not settled by the check's own
 * deadline. The timer does not keep the process alive and is cleared when the
 * probe settles first.
 */
async function probeWithinDeadline(
	overrides: SelfCheckOverrides
): Promise<boolean> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const deadline = new Promise<boolean>((resolve) => {
		timer = setTimeout(() => resolve(false), CHECK_TIMEOUT_MS + 1000);
		timer.unref();
	});
	try {
		return await Promise.race([guardRefusesLoopback(overrides), deadline]);
	} finally {
		clearTimeout(timer);
	}
}

async function runCheck(overrides: SelfCheckOverrides): Promise<void> {
	let passed = false;
	try {
		passed = await probeWithinDeadline(overrides);
	} catch {
		passed = false;
	}
	if (passed) {
		log.info("The address guard refused its test connection, as it must.");
	} else {
		guardState().disabled = true;
		log.error(
			"The address guard did not refuse an address it must refuse, so connections to user-supplied model addresses are switched off."
		);
	}
}

/**
 * Runs the check once for this process and returns when it has finished. Later
 * calls return the same answer. A request that reaches the guard while the
 * check is running waits for it.
 */
export function ensureGuardSelfCheck(
	overrides: SelfCheckOverrides = {}
): Promise<void> {
	const state = guardState();
	state.verdict ??= runCheck(overrides);
	return state.verdict;
}
