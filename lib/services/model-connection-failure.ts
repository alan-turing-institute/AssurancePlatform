/** How the model connection service reports a failure the user did not cause. */

import { TokenEncryptionUnavailableError } from "@/lib/auth/token-encryption";
import { errorClassName } from "@/lib/error-class-name";
import { logger } from "@/lib/logger";
import { Prisma } from "@/src/generated/prisma";

const log = logger.child({ component: "model-connection-service" });

/**
 * Turns an unexpected failure into the service's generic error. A missing
 * encryption key is rethrown for the caller to map. Only the error's class and
 * code are logged: a Prisma error message can echo the arguments of the failed
 * call, which include the encrypted key.
 */
export function failure(action: string, error: unknown): { error: string } {
	if (error instanceof TokenEncryptionUnavailableError) {
		throw error;
	}
	log.error(`Failed to ${action}`, {
		errorName: errorClassName(error),
		errorCode:
			error instanceof Prisma.PrismaClientKnownRequestError
				? error.code
				: undefined,
	});
	return { error: `Failed to ${action}` };
}
