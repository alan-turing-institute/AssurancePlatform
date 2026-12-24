import { describe, expect, it, vi } from "vitest";
import { decryptToken } from "@/lib/auth/token-encryption";
import {
	createConnection,
	getConnectionForUse,
} from "@/lib/services/model-connection-service";
import { captureLogs } from "../helpers/capture-logs";
import { expectSuccess } from "../utils/assertion-helpers";
import { createTestUser } from "../utils/prisma-factories";

vi.mock("@/lib/auth/token-encryption", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@/lib/auth/token-encryption")>();
	return { ...actual, decryptToken: vi.fn(actual.decryptToken) };
});

const HOSTILE_TEXT = "key sk-live-1 at db.internal";

describe("model connection service: what a failure logs", () => {
	it.each([
		[
			"a name getter that throws",
			Object.defineProperty(new Error("x"), "name", {
				get() {
					throw new Error(HOSTILE_TEXT);
				},
			}),
		],
		[
			"a name that is free text",
			Object.assign(new Error("x"), { name: HOSTILE_TEXT }),
		],
	])("returns the fixed error, and logs the name unknown, for an error with %s", async (_case, error) => {
		const user = await createTestUser();
		const connection = expectSuccess(
			await createConnection(user.id, {
				label: "Router",
				type: "OPENROUTER",
				apiKey: "sk-test-secret-value-123", // pragma: allowlist secret
			})
		);
		vi.mocked(decryptToken).mockImplementationOnce(() => {
			throw error;
		});
		const logs = captureLogs();

		try {
			expect(await getConnectionForUse(user.id, connection.id)).toEqual({
				error: "Failed to read the model connection",
			});
		} finally {
			logs.restore();
		}

		expect(logs.entries).toHaveLength(1);
		expect(logs.entries[0]).toMatchObject({ errorName: "unknown" });
		expect(JSON.stringify(logs.entries)).not.toContain("db.internal");
	});
});
