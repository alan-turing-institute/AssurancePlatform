import type { LookupFunction } from "node:net";
import { isBlockedAddress } from "@/lib/models/address-checks";
import { Agent } from "@/lib/models/real-undici";

/**
 * One text for an address that was refused and for one that could not be
 * reached. A name that resolves to a private address and a name that does not
 * resolve at all must look the same to the person who typed it, or the
 * connection test would tell them which internal names exist.
 */
export const NOT_REACHABLE_MESSAGE =
	"The model address could not be reached or is not allowed.";

const REASONS = {
	"invalid-url": "The model address is not a valid URL.",
	"unsupported-input": "Only a URL or a string can be fetched.",
	"credentials-in-url":
		"The model address must not contain a user name or password.",
	"insecure-url": "The model address must use https.",
	"blocked-address": NOT_REACHABLE_MESSAGE,
	redirect: "The model server answered with a redirect, which is not followed.",
	"response-too-large":
		"The model server's response is larger than the allowed size.",
	timeout: "The model server did not answer in time.",
	"request-failed": NOT_REACHABLE_MESSAGE,
	"guard-unavailable": NOT_REACHABLE_MESSAGE,
	"invalid-response": "The model server's response could not be used.",
} as const;

export type GuardedFetchErrorCode = keyof typeof REASONS;

/**
 * Why the guard refused or cut off a request. The message is fixed text for
 * the code and never includes the address, headers or body, so it is safe to
 * log and to show.
 */
export class GuardedFetchError extends Error {
	readonly code: GuardedFetchErrorCode;

	constructor(code: GuardedFetchErrorCode) {
		super(REASONS[code]);
		this.name = "GuardedFetchError";
		this.code = code;
	}
}

export type BlockCheck = (address: string) => boolean;

/**
 * Wraps a resolver so that it resolves every address of a name once and
 * refuses the connection when any of them is blocked. The connection is made
 * to the addresses this returns, so a second DNS answer cannot redirect it.
 */
function createCheckedLookup(
	resolve: LookupFunction,
	isBlocked: BlockCheck = isBlockedAddress
): LookupFunction {
	return (hostname, options, callback) => {
		resolve(hostname, { ...options, all: true }, (error, resolved, family) => {
			if (error) {
				callback(error, []);
				return;
			}
			const addresses = Array.isArray(resolved)
				? resolved
				: [{ address: resolved, family: family ?? 0 }];
			const [first] = addresses;
			if (!first || addresses.some(({ address }) => isBlocked(address))) {
				callback(new GuardedFetchError("blocked-address"), []);
				return;
			}
			if (options.all === true) {
				callback(null, addresses);
			} else {
				callback(null, first.address, first.family);
			}
		});
	};
}

/** An undici Agent whose every connection goes to an address that `createCheckedLookup` approved. */
export function createGuardedAgent(
	resolve: LookupFunction,
	isBlocked: BlockCheck = isBlockedAddress
): Agent {
	return new Agent({
		connect: { lookup: createCheckedLookup(resolve, isBlocked) },
	});
}
