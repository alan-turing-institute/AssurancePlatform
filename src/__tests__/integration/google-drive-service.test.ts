import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decryptToken, encryptToken } from "@/lib/auth/token-encryption";
import prisma from "@/lib/prisma";
import { captureLogs } from "../helpers/capture-logs";
import { createTestUser } from "../utils/prisma-factories";

/**
 * Mock boundary: `googleapis` only (decided in the issue's Design section).
 * `google.auth.OAuth2` is a class exposing the two methods the service
 * calls (`setCredentials`, `refreshAccessToken`); `google.drive()` returns
 * an object with the three `files` methods the service calls, each a
 * `vi.fn()` this file controls per test. Postgres stays real throughout —
 * never mock Prisma.
 */
const {
	mockSetCredentials,
	mockRefreshAccessToken,
	mockFilesList,
	mockFilesCreate,
	mockFilesGet,
	mockDrive,
} = vi.hoisted(() => ({
	mockSetCredentials: vi.fn(),
	mockRefreshAccessToken: vi.fn(),
	mockFilesList: vi.fn(),
	mockFilesCreate: vi.fn(),
	mockFilesGet: vi.fn(),
	mockDrive: vi.fn(),
}));

vi.mock("googleapis", () => {
	class OAuth2 {
		setCredentials = mockSetCredentials;
		refreshAccessToken = mockRefreshAccessToken;
	}
	return {
		google: {
			auth: { OAuth2 },
			drive: mockDrive,
		},
	};
});

const FOLDER_MIME = "application/vnd.google-apps.folder";
const JSON_MIME = "application/json";
const BACKUP_FILE_NAME_PATTERN =
	/^My_Case___v2_-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.json$/;
const ALL_UNDERSCORES_FILE_NAME_PATTERN =
	/^_______-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.json$/;

beforeEach(() => {
	vi.clearAllMocks();
	mockDrive.mockReturnValue({
		files: {
			list: mockFilesList,
			create: mockFilesCreate,
			get: mockFilesGet,
		},
	});
});

/** Sets the Google OAuth columns on a test user's row directly via Prisma. */
function setGoogleTokens(
	userId: string,
	overrides: Partial<{
		googleAccessToken: string | null;
		googleRefreshToken: string | null;
		googleTokenExpiresAt: Date | null;
	}> = {}
) {
	return prisma.user.update({
		where: { id: userId },
		data: {
			googleAccessToken:
				overrides.googleAccessToken === undefined
					? "test-access-token"
					: overrides.googleAccessToken,
			googleRefreshToken:
				overrides.googleRefreshToken === undefined
					? "test-refresh-token"
					: overrides.googleRefreshToken,
			googleTokenExpiresAt:
				overrides.googleTokenExpiresAt === undefined
					? new Date(Date.now() + 60 * 60 * 1000)
					: overrides.googleTokenExpiresAt,
			googleId: "google-test-id",
			googleEmail: "googleuser@example.com",
		},
	});
}

/** Folder search resolves to an existing "TEA Platform Backups" folder. */
function mockExistingFolder(folderId = "existing-folder-id") {
	mockFilesList.mockResolvedValueOnce({
		data: { files: [{ id: folderId, name: "TEA Platform Backups" }] },
	});
}

/** Folder search resolves to no match, and files.create makes one. */
function mockFolderCreation(newFolderId = "new-folder-id") {
	mockFilesList.mockResolvedValueOnce({ data: { files: [] } });
	mockFilesCreate.mockResolvedValueOnce({ data: { id: newFolderId } });
}

/**
 * Corrupts an envelope by flipping a bit in its first payload byte — always
 * a real ciphertext/tag byte. Flipping a character of the base64 STRING
 * instead (e.g. its last character) is only *sometimes* a real corruption:
 * when the payload's byte length isn't a multiple of 3, the last character
 * encodes some bits that base64 decoding discards, so certain flips there
 * silently round-trip to the same bytes.
 */
function tamper(encrypted: string): string {
	const [version, iv, payload] = encrypted.split(":") as [
		string,
		string,
		string,
	];
	const bytes = Buffer.from(payload, "base64url");
	const firstByte = bytes[0] ?? 0;
	bytes[0] = (firstByte + 1) % 256;
	return `${version}:${iv}:${bytes.toString("base64url")}`;
}

describe("hasGoogleToken / getUserGoogleTokens (via hasGoogleToken)", () => {
	it("returns true for a valid, unexpired token", async () => {
		const user = await createTestUser();
		await setGoogleTokens(user.id);

		const { hasGoogleToken } = await import(
			"@/lib/services/google-drive-service"
		);
		expect(await hasGoogleToken(user.id)).toBe(true);
	});

	it("returns false when the user has no access token", async () => {
		const user = await createTestUser();
		// No setGoogleTokens call — googleAccessToken stays null.

		const { hasGoogleToken } = await import(
			"@/lib/services/google-drive-service"
		);
		expect(await hasGoogleToken(user.id)).toBe(false);
	});

	it("refreshes an expired token, calling refreshAccessToken and writing the new token + expiry back to the user row", async () => {
		const user = await createTestUser();
		const pastExpiry = new Date(Date.now() - 60 * 1000);
		await setGoogleTokens(user.id, { googleTokenExpiresAt: pastExpiry });

		const newExpiry = Date.now() + 60 * 60 * 1000;
		mockRefreshAccessToken.mockResolvedValueOnce({
			credentials: { access_token: "refreshed-token", expiry_date: newExpiry },
		});

		const { hasGoogleToken } = await import(
			"@/lib/services/google-drive-service"
		);
		expect(await hasGoogleToken(user.id)).toBe(true);
		expect(mockRefreshAccessToken).toHaveBeenCalledTimes(1);

		// The refreshed token is written back encrypted (lib/auth/token-encryption.ts) —
		// decrypt before comparing to the plaintext the mock returned.
		const updated = await prisma.user.findUnique({ where: { id: user.id } });
		expect(updated?.googleAccessToken).not.toBe("refreshed-token");
		expect(
			updated?.googleAccessToken && decryptToken(updated.googleAccessToken)
		).toBe("refreshed-token");
		expect(updated?.googleTokenExpiresAt?.getTime()).toBe(newExpiry);
	});

	it("treats a token inside the 5-minute expiry buffer as expired and refreshes it", async () => {
		const user = await createTestUser();
		const withinBuffer = new Date(Date.now() + 60 * 1000); // 1 min out
		await setGoogleTokens(user.id, { googleTokenExpiresAt: withinBuffer });

		mockRefreshAccessToken.mockResolvedValueOnce({
			credentials: {
				access_token: "buffer-refreshed-token",
				expiry_date: Date.now() + 60 * 60 * 1000,
			},
		});

		const { hasGoogleToken } = await import(
			"@/lib/services/google-drive-service"
		);
		expect(await hasGoogleToken(user.id)).toBe(true);
		expect(mockRefreshAccessToken).toHaveBeenCalledTimes(1);
	});

	it("returns false for an expired token with no refresh token available", async () => {
		const user = await createTestUser();
		await setGoogleTokens(user.id, {
			googleTokenExpiresAt: new Date(Date.now() - 60 * 1000),
			googleRefreshToken: null,
		});

		const { hasGoogleToken } = await import(
			"@/lib/services/google-drive-service"
		);
		expect(await hasGoogleToken(user.id)).toBe(false);
		expect(mockRefreshAccessToken).not.toHaveBeenCalled();
	});

	it("returns false when refreshAccessToken throws, and leaves the stored token/expiry unchanged", async () => {
		const user = await createTestUser();
		const originalExpiry = new Date(Date.now() - 60 * 1000);
		await setGoogleTokens(user.id, {
			googleAccessToken: "stale-token",
			googleTokenExpiresAt: originalExpiry,
		});
		mockRefreshAccessToken.mockRejectedValueOnce(new Error("refresh failed"));

		const { hasGoogleToken } = await import(
			"@/lib/services/google-drive-service"
		);
		expect(await hasGoogleToken(user.id)).toBe(false);

		const unchanged = await prisma.user.findUnique({ where: { id: user.id } });
		expect(unchanged?.googleAccessToken).toBe("stale-token");
		expect(unchanged?.googleTokenExpiresAt?.getTime()).toBe(
			originalExpiry.getTime()
		);
	});

	it("clears the stored tokens and reports TOKEN_REVOKED when Google's refresh error carries invalid_grant in the response body", async () => {
		const user = await createTestUser();
		await setGoogleTokens(user.id, {
			googleTokenExpiresAt: new Date(Date.now() - 60 * 1000),
		});
		const revokedError = Object.assign(new Error("invalid_grant"), {
			response: { data: { error: "invalid_grant" } },
		});
		mockRefreshAccessToken.mockRejectedValueOnce(revokedError);

		const { uploadBackupToDrive } = await import(
			"@/lib/services/google-drive-service"
		);
		const result = await uploadBackupToDrive(user.id, "Case", "{}");

		expect("error" in result).toBe(true);
		if (!("error" in result)) {
			throw new Error("expected failure");
		}
		expect(result.driveError.code).toBe("TOKEN_REVOKED");

		const updated = await prisma.user.findUnique({ where: { id: user.id } });
		expect(updated?.googleAccessToken).toBeNull();
		expect(updated?.googleRefreshToken).toBeNull();
		expect(updated?.googleTokenExpiresAt).toBeNull();
		// googleId/googleEmail survive so Google sign-in still works.
		expect(updated?.googleId).toBe("google-test-id");
		expect(updated?.googleEmail).toBe("googleuser@example.com");
	});

	it("clears the stored tokens and reports TOKEN_REVOKED when only the error message text carries invalid_grant", async () => {
		const user = await createTestUser();
		await setGoogleTokens(user.id, {
			googleTokenExpiresAt: new Date(Date.now() - 60 * 1000),
		});
		mockRefreshAccessToken.mockRejectedValueOnce(
			new Error("invalid_grant: Token has been expired or revoked.")
		);

		const { hasGoogleToken } = await import(
			"@/lib/services/google-drive-service"
		);
		expect(await hasGoogleToken(user.id)).toBe(false);

		const updated = await prisma.user.findUnique({ where: { id: user.id } });
		expect(updated?.googleAccessToken).toBeNull();
		expect(updated?.googleRefreshToken).toBeNull();
	});

	it.each([
		[
			"invalid_grant",
			"Google access revoked; cleared stored Drive tokens",
			400,
		],
		["server_error", "Failed to refresh Google token", 503],
	])("logs a refresh that fails with %s by class and status, with none of the error's text", async (googleCode, logMessage, status) => {
		const user = await createTestUser();
		await setGoogleTokens(user.id, {
			googleTokenExpiresAt: new Date(Date.now() - 60 * 1000),
		});
		const error = Object.assign(new Error(`${googleCode} marker-in-message`), {
			response: { status, data: { error: googleCode } },
		});
		error.stack = `Error: ${googleCode}\n    at marker-in-stack`;
		mockRefreshAccessToken.mockRejectedValueOnce(error);
		const { hasGoogleToken } = await import(
			"@/lib/services/google-drive-service"
		);
		const logs = captureLogs();

		try {
			await hasGoogleToken(user.id);
		} finally {
			logs.restore();
		}

		expect(logs.entries).toContainEqual(
			expect.objectContaining({
				msg: logMessage,
				userId: user.id,
				errorName: "Error",
				status,
				oauthError: googleCode,
			})
		);
		expect(JSON.stringify(logs.entries)).not.toContain("marker-in");
	});

	it.each([
		["free text", "marker-in-body: no such client"],
		["an object", { message: "marker-in-body" }],
	])("logs no OAuth error when the response body's error is %s", async (_kind, bodyError) => {
		const user = await createTestUser();
		await setGoogleTokens(user.id, {
			googleTokenExpiresAt: new Date(Date.now() - 60 * 1000),
		});
		mockRefreshAccessToken.mockRejectedValueOnce(
			Object.assign(new Error("request failed"), {
				response: { status: 401, data: { error: bodyError } },
			})
		);
		const { hasGoogleToken } = await import(
			"@/lib/services/google-drive-service"
		);
		const logs = captureLogs();

		try {
			await hasGoogleToken(user.id);
		} finally {
			logs.restore();
		}

		expect(logs.entries).toHaveLength(1);
		expect(logs.entries[0]?.oauthError).toBeUndefined();
		expect(JSON.stringify(logs.entries)).not.toContain("marker-in");
	});

	it.each([
		["a short code", "ENOTFOUND", "ENOTFOUND"],
		["a long code", "E".repeat(65), undefined],
		["free text", "no route to db.internal", undefined],
	])("logs the code of a failed refresh when it is %s", async (_kind, code, written) => {
		const user = await createTestUser();
		await setGoogleTokens(user.id, {
			googleTokenExpiresAt: new Date(Date.now() - 60 * 1000),
		});
		mockRefreshAccessToken.mockRejectedValueOnce(
			Object.assign(new Error("request failed"), { code })
		);
		const { hasGoogleToken } = await import(
			"@/lib/services/google-drive-service"
		);
		const logs = captureLogs();

		try {
			await hasGoogleToken(user.id);
		} finally {
			logs.restore();
		}

		expect(logs.entries).toHaveLength(1);
		expect(logs.entries[0]?.code).toBe(written);
	});

	it("returns false and leaves the user row unchanged when the refresh response carries no access_token", async () => {
		const user = await createTestUser();
		const originalExpiry = new Date(Date.now() - 60 * 1000);
		await setGoogleTokens(user.id, {
			googleAccessToken: "stale-token",
			googleTokenExpiresAt: originalExpiry,
		});
		// Refresh "succeeds" (resolves, doesn't throw) but the credentials
		// object carries no access_token — the service's own defensive guard
		// (google-drive-service.ts:117-119) must treat this the same as a
		// thrown refresh failure.
		mockRefreshAccessToken.mockResolvedValueOnce({ credentials: {} });

		const { hasGoogleToken } = await import(
			"@/lib/services/google-drive-service"
		);
		expect(await hasGoogleToken(user.id)).toBe(false);

		const unchanged = await prisma.user.findUnique({ where: { id: user.id } });
		expect(unchanged?.googleAccessToken).toBe("stale-token");
		expect(unchanged?.googleTokenExpiresAt?.getTime()).toBe(
			originalExpiry.getTime()
		);
	});

	// The expiry check is `expiresAt.getTime() - bufferMs < now.getTime()` —
	// strictly less-than, so an expiry exactly 5 minutes out is NOT expired.
	// Fake timers freeze `now` for the whole call so the boundary can't be
	// crossed by real elapsed time between building the fixture and the
	// service reading `new Date()` internally (both dates are derived from
	// one `Date.now()` snapshot, per the review request).
	it("does not refresh when the expiry sits exactly on the 5-minute buffer boundary", async () => {
		const user = await createTestUser();
		const snapshot = new Date("2026-01-01T00:00:00.000Z");
		vi.useFakeTimers();
		vi.setSystemTime(snapshot);
		try {
			const exactlyFiveMinutesOut = new Date(
				snapshot.getTime() + 5 * 60 * 1000
			);
			await setGoogleTokens(user.id, {
				googleTokenExpiresAt: exactlyFiveMinutesOut,
			});

			const { hasGoogleToken } = await import(
				"@/lib/services/google-drive-service"
			);
			expect(await hasGoogleToken(user.id)).toBe(true);
			expect(mockRefreshAccessToken).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it("refreshes when the expiry sits 1ms inside the 5-minute buffer boundary", async () => {
		const user = await createTestUser();
		const snapshot = new Date("2026-01-01T00:00:00.000Z");
		vi.useFakeTimers();
		vi.setSystemTime(snapshot);
		try {
			const oneMsInsideBuffer = new Date(
				snapshot.getTime() + 5 * 60 * 1000 - 1
			);
			await setGoogleTokens(user.id, {
				googleTokenExpiresAt: oneMsInsideBuffer,
			});
			mockRefreshAccessToken.mockResolvedValueOnce({
				credentials: {
					access_token: "boundary-refreshed-token",
					expiry_date: snapshot.getTime() + 60 * 60 * 1000,
				},
			});

			const { hasGoogleToken } = await import(
				"@/lib/services/google-drive-service"
			);
			expect(await hasGoogleToken(user.id)).toBe(true);
			expect(mockRefreshAccessToken).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("createDriveClient (via uploadBackupToDrive)", () => {
	it("builds the Drive client with the user's stored access token", async () => {
		const user = await createTestUser();
		await setGoogleTokens(user.id, { googleAccessToken: "specific-token" });
		mockExistingFolder();
		mockFilesCreate.mockResolvedValueOnce({
			data: { id: "file-id", webViewLink: "https://drive/file-id" },
		});

		const { uploadBackupToDrive } = await import(
			"@/lib/services/google-drive-service"
		);
		const result = await uploadBackupToDrive(user.id, "Case", "{}");

		expect("data" in result).toBe(true);
		expect(mockSetCredentials).toHaveBeenCalledWith(
			expect.objectContaining({
				access_token: "specific-token",
				refresh_token: "test-refresh-token",
			})
		);
	});
});

// TOKEN_EXPIRED and REFRESH_FAILED are produced inside
// createDriveClient/getUserGoogleTokens, downstream of the exact check
// `hasGoogleToken()` performs. Every route (`app/api/cases/backup/gdrive`,
// `app/api/cases/import/gdrive`) calls `hasGoogleToken()` first and returns
// its own 403 "not connected" before ever calling uploadBackupToDrive/
// downloadFileFromDrive — so a route request can't observe either code in
// normal operation; hasGoogleToken() would already have failed on the same
// underlying condition. Tested here, calling the service directly, rather
// than at the route (see `api-cases-backup-gdrive.test.ts`'s comment).
describe("createDriveClient — TOKEN_EXPIRED / REFRESH_FAILED (via uploadBackupToDrive)", () => {
	it("returns TOKEN_EXPIRED when the token is expired and no refresh token is stored", async () => {
		const user = await createTestUser();
		await setGoogleTokens(user.id, {
			googleTokenExpiresAt: new Date(Date.now() - 60 * 1000),
			googleRefreshToken: null,
		});

		const { uploadBackupToDrive } = await import(
			"@/lib/services/google-drive-service"
		);
		const result = await uploadBackupToDrive(user.id, "Case", "{}");

		expect("error" in result).toBe(true);
		if (!("error" in result)) {
			throw new Error("expected failure");
		}
		expect(result.driveError.code).toBe("TOKEN_EXPIRED");
	});

	it("returns REFRESH_FAILED when refreshing an expired token throws", async () => {
		const user = await createTestUser();
		await setGoogleTokens(user.id, {
			googleTokenExpiresAt: new Date(Date.now() - 60 * 1000),
		});
		mockRefreshAccessToken.mockRejectedValueOnce(new Error("refresh failed"));

		const { uploadBackupToDrive } = await import(
			"@/lib/services/google-drive-service"
		);
		const result = await uploadBackupToDrive(user.id, "Case", "{}");

		expect("error" in result).toBe(true);
		if (!("error" in result)) {
			throw new Error("expected failure");
		}
		expect(result.driveError.code).toBe("REFRESH_FAILED");
	});
});

describe("getOrCreateBackupFolder (via uploadBackupToDrive)", () => {
	it("reuses an existing 'TEA Platform Backups' folder without creating one", async () => {
		const user = await createTestUser();
		await setGoogleTokens(user.id);
		mockExistingFolder("reused-folder-id");
		mockFilesCreate.mockResolvedValueOnce({
			data: { id: "file-id", webViewLink: undefined },
		});

		const { uploadBackupToDrive } = await import(
			"@/lib/services/google-drive-service"
		);
		await uploadBackupToDrive(user.id, "Case", "{}");

		// files.create is called exactly once — for the file, not the folder.
		expect(mockFilesCreate).toHaveBeenCalledTimes(1);
		expect(mockFilesCreate).toHaveBeenCalledWith(
			expect.objectContaining({
				requestBody: expect.objectContaining({ parents: ["reused-folder-id"] }),
			})
		);
	});

	it("creates the folder with the folder MIME type when none exists", async () => {
		const user = await createTestUser();
		await setGoogleTokens(user.id);
		mockFolderCreation("brand-new-folder-id");
		mockFilesCreate.mockResolvedValueOnce({
			data: { id: "file-id", webViewLink: undefined },
		});

		const { uploadBackupToDrive } = await import(
			"@/lib/services/google-drive-service"
		);
		await uploadBackupToDrive(user.id, "Case", "{}");

		expect(mockFilesCreate).toHaveBeenCalledTimes(2);
		expect(mockFilesCreate).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({
				requestBody: expect.objectContaining({ mimeType: FOLDER_MIME }),
			})
		);
		expect(mockFilesCreate).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				requestBody: expect.objectContaining({
					parents: ["brand-new-folder-id"],
				}),
			})
		);
	});
});

describe("uploadBackupToDrive", () => {
	it("names the file '<sanitised case name>-<timestamp>.json', uploads inside the folder, and returns fileId/fileName/webViewLink", async () => {
		const user = await createTestUser();
		await setGoogleTokens(user.id);
		mockExistingFolder("folder-id");
		mockFilesCreate.mockResolvedValueOnce({
			data: { id: "new-file-id", webViewLink: "https://drive/new-file-id" },
		});

		const { uploadBackupToDrive } = await import(
			"@/lib/services/google-drive-service"
		);
		const result = await uploadBackupToDrive(
			user.id,
			"My Case! (v2)",
			'{"hello":"world"}'
		);

		expect("data" in result).toBe(true);
		if (!("data" in result)) {
			throw new Error("expected success");
		}
		expect(result.data.fileId).toBe("new-file-id");
		expect(result.data.webViewLink).toBe("https://drive/new-file-id");
		expect(result.data.fileName).toMatch(BACKUP_FILE_NAME_PATTERN);

		expect(mockFilesCreate).toHaveBeenCalledWith(
			expect.objectContaining({
				requestBody: expect.objectContaining({ parents: ["folder-id"] }),
				media: expect.objectContaining({ mimeType: JSON_MIME }),
			})
		);
	});

	it("passes the exact JSON content through the upload's media body stream", async () => {
		const user = await createTestUser();
		await setGoogleTokens(user.id);
		mockExistingFolder("folder-id");
		const jsonContent = '{"hello":"world","nested":{"a":1}}';
		let capturedBody = "";
		mockFilesCreate.mockImplementationOnce(
			async (args: { media: { body: AsyncIterable<string> } }) => {
				for await (const chunk of args.media.body) {
					capturedBody += chunk;
				}
				return { data: { id: "file-id", webViewLink: undefined } };
			}
		);

		const { uploadBackupToDrive } = await import(
			"@/lib/services/google-drive-service"
		);
		const result = await uploadBackupToDrive(user.id, "Case", jsonContent);

		expect("data" in result).toBe(true);
		expect(capturedBody).toBe(jsonContent);
	});

	it("sanitises a case name made entirely of stripped characters to all underscores", async () => {
		const user = await createTestUser();
		await setGoogleTokens(user.id);
		mockExistingFolder("folder-id");
		mockFilesCreate.mockResolvedValueOnce({
			data: { id: "file-id", webViewLink: undefined },
		});

		const { uploadBackupToDrive } = await import(
			"@/lib/services/google-drive-service"
		);
		const result = await uploadBackupToDrive(user.id, "!!! ???", "{}");

		expect("data" in result).toBe(true);
		if (!("data" in result)) {
			throw new Error("expected success");
		}
		// "!!! ???" is 7 characters, every one of them stripped by
		// `[^a-zA-Z0-9-_]` — the sanitised name is 7 underscores, not an
		// empty string.
		expect(result.data.fileName).toMatch(ALL_UNDERSCORES_FILE_NAME_PATTERN);
	});

	it("returns an API_ERROR result carrying the SDK's message when the upload throws", async () => {
		const user = await createTestUser();
		await setGoogleTokens(user.id);
		mockExistingFolder();
		mockFilesCreate.mockRejectedValueOnce(new Error("quota exceeded"));

		const { uploadBackupToDrive } = await import(
			"@/lib/services/google-drive-service"
		);
		const result = await uploadBackupToDrive(user.id, "Case", "{}");

		expect("error" in result).toBe(true);
		if (!("error" in result)) {
			throw new Error("expected failure");
		}
		expect(result.driveError.code).toBe("API_ERROR");
		expect(result.error).toBe("quota exceeded");
	});

	it("returns a NO_TOKEN error when the user has no Google token", async () => {
		const user = await createTestUser();

		const { uploadBackupToDrive } = await import(
			"@/lib/services/google-drive-service"
		);
		const result = await uploadBackupToDrive(user.id, "Case", "{}");

		expect("error" in result).toBe(true);
		if (!("error" in result)) {
			throw new Error("expected failure");
		}
		expect(result.driveError.code).toBe("NO_TOKEN");
	});
});

describe("downloadFileFromDrive", () => {
	function mockMetadataThenContent(mimeType: string, content = "file body") {
		mockFilesGet
			.mockImplementationOnce(async () => ({
				data: { name: "backup.json", mimeType },
			}))
			.mockImplementationOnce(async () => ({ data: content }));
	}

	it("returns content and name for a JSON file", async () => {
		const user = await createTestUser();
		await setGoogleTokens(user.id);
		mockMetadataThenContent(JSON_MIME, '{"case":{}}');

		const { downloadFileFromDrive } = await import(
			"@/lib/services/google-drive-service"
		);
		const result = await downloadFileFromDrive(user.id, "file-id");

		expect("data" in result).toBe(true);
		if (!("data" in result)) {
			throw new Error("expected success");
		}
		expect(result.data.content).toBe('{"case":{}}');
		expect(result.data.name).toBe("backup.json");
		expect(mockFilesGet).toHaveBeenCalledTimes(2);
	});

	it("rejects a non-JSON file before fetching its content", async () => {
		const user = await createTestUser();
		await setGoogleTokens(user.id);
		mockFilesGet.mockImplementationOnce(async () => ({
			data: { name: "notes.txt", mimeType: "text/plain" },
		}));

		const { downloadFileFromDrive } = await import(
			"@/lib/services/google-drive-service"
		);
		const result = await downloadFileFromDrive(user.id, "file-id");

		expect("error" in result).toBe(true);
		if (!("error" in result)) {
			throw new Error("expected failure");
		}
		expect(result.driveError.code).toBe("API_ERROR");
		// Only the metadata fetch happened — content fetch was never attempted.
		expect(mockFilesGet).toHaveBeenCalledTimes(1);
	});

	it("returns an API_ERROR result carrying the SDK's message when the SDK throws", async () => {
		const user = await createTestUser();
		await setGoogleTokens(user.id);
		mockFilesGet.mockRejectedValueOnce(new Error("file not found"));

		const { downloadFileFromDrive } = await import(
			"@/lib/services/google-drive-service"
		);
		const result = await downloadFileFromDrive(user.id, "file-id");

		expect("error" in result).toBe(true);
		if (!("error" in result)) {
			throw new Error("expected failure");
		}
		expect(result.driveError.code).toBe("API_ERROR");
		expect(result.error).toBe("file not found");
	});
});

describe("listBackupFiles", () => {
	it("maps Drive file fields onto DriveFileMetadata", async () => {
		const user = await createTestUser();
		await setGoogleTokens(user.id);
		mockExistingFolder("folder-id");
		mockFilesList.mockResolvedValueOnce({
			data: {
				files: [
					{
						id: "file-1",
						name: "backup-1.json",
						mimeType: JSON_MIME,
						createdTime: "2026-01-01T00:00:00.000Z",
						modifiedTime: "2026-01-02T00:00:00.000Z",
						size: "1234",
					},
				],
			},
		});

		const { listBackupFiles } = await import(
			"@/lib/services/google-drive-service"
		);
		const files = await listBackupFiles(user.id);

		expect(files).toEqual([
			{
				id: "file-1",
				name: "backup-1.json",
				mimeType: JSON_MIME,
				createdTime: "2026-01-01T00:00:00.000Z",
				modifiedTime: "2026-01-02T00:00:00.000Z",
				size: "1234",
			},
		]);
	});

	it("returns an empty array when the user has no token", async () => {
		const user = await createTestUser();

		const { listBackupFiles } = await import(
			"@/lib/services/google-drive-service"
		);
		expect(await listBackupFiles(user.id)).toEqual([]);
	});

	it("returns an empty array when finding/creating the folder fails", async () => {
		const user = await createTestUser();
		await setGoogleTokens(user.id);
		mockFilesList.mockRejectedValueOnce(new Error("folder search failed"));

		const { listBackupFiles } = await import(
			"@/lib/services/google-drive-service"
		);
		expect(await listBackupFiles(user.id)).toEqual([]);
	});

	it("returns an empty array when listing files in the folder fails", async () => {
		const user = await createTestUser();
		await setGoogleTokens(user.id);
		mockExistingFolder("folder-id");
		mockFilesList.mockRejectedValueOnce(new Error("list failed"));

		const { listBackupFiles } = await import(
			"@/lib/services/google-drive-service"
		);
		expect(await listBackupFiles(user.id)).toEqual([]);
	});
});

describe("DRIVE_ERROR_MAP", () => {
	// All seven codes are now produced somewhere in this service: TOKEN_EXPIRED
	// (expired token, no refresh token), REFRESH_FAILED (refresh attempted
	// and failed) and TOKEN_REVOKED (refresh attempted, Google reports
	// invalid_grant) from `getUserGoogleTokens`/`createDriveClient`; FORBIDDEN
	// and NOT_FOUND from a 403/404 thrown by the Drive SDK, classified by
	// `classifyGoogleApiError`. Route-level tests proving each maps to the
	// right status live in `api-cases-backup-gdrive.test.ts` and
	// `api-cases-import-gdrive.test.ts`. This test pins the map's own data.
	it("maps every GoogleDriveErrorCode to the documented ErrorCode", async () => {
		const { DRIVE_ERROR_MAP } = await import(
			"@/lib/services/google-drive-service"
		);
		expect(DRIVE_ERROR_MAP).toEqual({
			NO_TOKEN: "FORBIDDEN",
			TOKEN_EXPIRED: "UNAUTHORISED",
			REFRESH_FAILED: "UNAUTHORISED",
			TOKEN_REVOKED: "UNAUTHORISED",
			NOT_FOUND: "NOT_FOUND",
			FORBIDDEN: "FORBIDDEN",
			API_ERROR: "INTERNAL",
		});
	});
});

describe("needsGoogleReauthorisation", () => {
	it("returns false when the user has never linked Google", async () => {
		const user = await createTestUser();

		const { needsGoogleReauthorisation } = await import(
			"@/lib/services/google-drive-service"
		);
		expect(await needsGoogleReauthorisation(user.id)).toBe(false);
	});

	it("returns false when Google is linked and the refresh token is present", async () => {
		const user = await createTestUser();
		await setGoogleTokens(user.id);

		const { needsGoogleReauthorisation } = await import(
			"@/lib/services/google-drive-service"
		);
		expect(await needsGoogleReauthorisation(user.id)).toBe(false);
	});

	it("returns true when Google is linked but the refresh token is gone", async () => {
		const user = await createTestUser();
		await setGoogleTokens(user.id, { googleRefreshToken: null });

		const { needsGoogleReauthorisation } = await import(
			"@/lib/services/google-drive-service"
		);
		expect(await needsGoogleReauthorisation(user.id)).toBe(true);
	});
});

describe("OAuth token encryption (getUserGoogleTokens, via uploadBackupToDrive)", () => {
	const originalKey = process.env.TOKEN_ENCRYPTION_KEY;

	beforeEach(() => {
		process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 5).toString("base64");
	});

	afterEach(() => {
		if (originalKey === undefined) {
			Reflect.deleteProperty(process.env, "TOKEN_ENCRYPTION_KEY");
		} else {
			process.env.TOKEN_ENCRYPTION_KEY = originalKey;
		}
	});

	it("decrypts stored ciphertext before using it as the Drive credentials", async () => {
		const user = await createTestUser();
		await setGoogleTokens(user.id, {
			googleAccessToken: encryptToken("plain-access-token"),
			googleRefreshToken: encryptToken("plain-refresh-token"),
		});
		mockExistingFolder();
		mockFilesCreate.mockResolvedValueOnce({
			data: { id: "file-id", webViewLink: undefined },
		});

		const { uploadBackupToDrive } = await import(
			"@/lib/services/google-drive-service"
		);
		const result = await uploadBackupToDrive(user.id, "Case", "{}");

		expect("data" in result).toBe(true);
		expect(mockSetCredentials).toHaveBeenCalledWith(
			expect.objectContaining({
				access_token: "plain-access-token",
				refresh_token: "plain-refresh-token",
			})
		);
	});

	it("still accepts legacy plaintext tokens (no encryption envelope)", async () => {
		const user = await createTestUser();
		await setGoogleTokens(user.id, {
			googleAccessToken: "legacy-plaintext-access-token",
			googleRefreshToken: "legacy-plaintext-refresh-token",
		});
		mockExistingFolder();
		mockFilesCreate.mockResolvedValueOnce({
			data: { id: "file-id", webViewLink: undefined },
		});

		const { uploadBackupToDrive } = await import(
			"@/lib/services/google-drive-service"
		);
		const result = await uploadBackupToDrive(user.id, "Case", "{}");

		expect("data" in result).toBe(true);
		expect(mockSetCredentials).toHaveBeenCalledWith(
			expect.objectContaining({
				access_token: "legacy-plaintext-access-token",
				refresh_token: "legacy-plaintext-refresh-token",
			})
		);
	});

	it("treats a tampered stored access token as absent (NO_TOKEN), logging via the token-encryption component, rather than throwing", async () => {
		const user = await createTestUser();
		const encrypted = encryptToken("plain-access-token");
		await setGoogleTokens(user.id, { googleAccessToken: tamper(encrypted) });

		const logs = captureLogs();
		try {
			const { uploadBackupToDrive } = await import(
				"@/lib/services/google-drive-service"
			);
			const result = await uploadBackupToDrive(user.id, "Case", "{}");

			expect("error" in result).toBe(true);
			if (!("error" in result)) {
				throw new Error("expected failure");
			}
			expect(result.driveError.code).toBe("NO_TOKEN");

			const errorLog = logs.entries.find(
				(entry) =>
					entry.level === "error" && entry.component === "token-encryption"
			);
			expect(errorLog).toBeDefined();
		} finally {
			logs.restore();
		}
	});
});
