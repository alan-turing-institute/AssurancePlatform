import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureLogs } from "@/src/__tests__/helpers/capture-logs";

/**
 * Unit coverage for the one file that calls the `@azure/storage-blob` SDK
 * directly — every other test in the repo mocks this module wholesale, so
 * nothing else exercises its branches. `@azure/storage-blob` itself is the
 * one permitted mocked boundary; everything below it (the container/blob
 * client chain) is a hand-built stand-in, and everything above it
 * (`azureDownloadBlob`/`azureUploadBlob`/`azureDeleteBlob`) runs for real.
 */

const { blobClient, blobServiceClientCtor } = vi.hoisted(() => {
	const client = {
		download: vi.fn(),
		uploadData: vi.fn(),
		delete: vi.fn(),
	};
	const getBlockBlobClient = vi.fn(() => client);
	const getContainerClient = vi.fn(() => ({ getBlockBlobClient }));
	// A real `function`, not an arrow function — `azure-blob-adapter.ts` calls
	// `new BlobServiceClient(...)`, and only a `function`/`class` mock can
	// stand in as a constructor.
	const ctor = vi.fn(function MockBlobServiceClient() {
		return { getContainerClient };
	});
	return { blobClient: client, blobServiceClientCtor: ctor };
});

vi.mock("@azure/storage-blob", () => ({
	BlobServiceClient: blobServiceClientCtor,
	StorageSharedKeyCredential: vi.fn(),
}));

const { azureDeleteBlob, azureDownloadBlob, azureUploadBlob } = await import(
	"./azure-blob-adapter"
);

const VALID_KEY = "cases/case-1/case-information/a.png";
const TRAVERSAL_KEY = "../etc/passwd";

function configureAzureEnv() {
	vi.stubEnv("AZURE_STORAGE_ACCOUNT_NAME", "testaccount");
	vi.stubEnv("AZURE_STORAGE_ACCOUNT_KEY", "dGVzdGtleQ==");
}

beforeEach(() => {
	vi.clearAllMocks();
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("azureDownloadBlob", () => {
	it("returns null without constructing a client when Azure isn't configured", async () => {
		expect(await azureDownloadBlob(VALID_KEY)).toBeNull();
		expect(blobServiceClientCtor).not.toHaveBeenCalled();
	});

	it("returns the bytes and content type on success", async () => {
		configureAzureEnv();
		blobClient.download.mockResolvedValue({
			readableStreamBody: [Buffer.from("hello")],
			contentType: "image/png",
		});

		const result = await azureDownloadBlob(VALID_KEY);

		expect(result).toEqual({
			data: Buffer.from("hello"),
			contentType: "image/png",
		});
	});

	it("returns null for a not-found blob", async () => {
		configureAzureEnv();
		blobClient.download.mockRejectedValue({ statusCode: 404 });

		expect(await azureDownloadBlob(VALID_KEY)).toBeNull();
	});

	it("returns null for any other download error", async () => {
		configureAzureEnv();
		blobClient.download.mockRejectedValue(new Error("boom"));

		expect(await azureDownloadBlob(VALID_KEY)).toBeNull();
	});

	it("refuses a traversal key before ever constructing a client", async () => {
		configureAzureEnv();

		expect(await azureDownloadBlob(TRAVERSAL_KEY)).toBeNull();
		expect(blobServiceClientCtor).not.toHaveBeenCalled();
	});
});

describe("azureUploadBlob", () => {
	it("returns false without constructing a client when Azure isn't configured", async () => {
		expect(
			await azureUploadBlob(VALID_KEY, Buffer.from("x"), "image/png")
		).toBe(false);
		expect(blobServiceClientCtor).not.toHaveBeenCalled();
	});

	it("returns true on success", async () => {
		configureAzureEnv();
		blobClient.uploadData.mockResolvedValue(undefined);

		expect(
			await azureUploadBlob(VALID_KEY, Buffer.from("x"), "image/png")
		).toBe(true);
	});

	it("returns false when the upload throws", async () => {
		configureAzureEnv();
		blobClient.uploadData.mockRejectedValue(new Error("boom"));

		expect(
			await azureUploadBlob(VALID_KEY, Buffer.from("x"), "image/png")
		).toBe(false);
	});

	it("refuses a traversal key before ever constructing a client", async () => {
		configureAzureEnv();

		expect(
			await azureUploadBlob(TRAVERSAL_KEY, Buffer.from("x"), "image/png")
		).toBe(false);
		expect(blobServiceClientCtor).not.toHaveBeenCalled();
	});
});

describe("azureDeleteBlob", () => {
	it("returns false without constructing a client when Azure isn't configured", async () => {
		expect(await azureDeleteBlob(VALID_KEY)).toBe(false);
		expect(blobServiceClientCtor).not.toHaveBeenCalled();
	});

	it("returns true on success", async () => {
		configureAzureEnv();
		blobClient.delete.mockResolvedValue(undefined);

		expect(await azureDeleteBlob(VALID_KEY)).toBe(true);
	});

	it("returns true for an already-absent blob", async () => {
		configureAzureEnv();
		blobClient.delete.mockRejectedValue({ statusCode: 404 });

		expect(await azureDeleteBlob(VALID_KEY)).toBe(true);
	});

	it("returns false for any other delete error", async () => {
		configureAzureEnv();
		blobClient.delete.mockRejectedValue(new Error("boom"));

		expect(await azureDeleteBlob(VALID_KEY)).toBe(false);
	});

	it("refuses a traversal key before ever constructing a client", async () => {
		configureAzureEnv();

		expect(await azureDeleteBlob(TRAVERSAL_KEY)).toBe(false);
		expect(blobServiceClientCtor).not.toHaveBeenCalled();
	});
});

/** An SDK-shaped failure whose message and stack both carry a marker. */
function markedError(code: string) {
	const error = Object.assign(new Error("marker-in-message"), {
		name: "RestError",
		statusCode: 403,
		code,
	});
	error.stack = "RestError: marker-in-message\n    at marker-in-stack";
	return error;
}

describe("failure log lines", () => {
	it.each([
		[
			"Failed to upload blob",
			blobClient.uploadData,
			() => azureUploadBlob(VALID_KEY, Buffer.from("x"), "image/png"),
		],
		[
			"Failed to download blob",
			blobClient.download,
			() => azureDownloadBlob(VALID_KEY),
		],
		[
			"Failed to delete blob",
			blobClient.delete,
			() => azureDeleteBlob(VALID_KEY),
		],
	])("%s logs the class, status and code, and none of the error's text", async (message, sdkCall, run) => {
		configureAzureEnv();
		sdkCall.mockRejectedValue(markedError("AuthenticationFailed"));
		const logs = captureLogs();

		try {
			await run();
		} finally {
			logs.restore();
		}

		expect(logs.entries).toEqual([
			expect.objectContaining({
				msg: message,
				key: VALID_KEY,
				errorName: "RestError",
				statusCode: 403,
				code: "AuthenticationFailed",
			}),
		]);
		expect(JSON.stringify(logs.entries)).not.toContain("marker-in");
	});

	it("leaves out a code that is not a short code", async () => {
		configureAzureEnv();
		blobClient.delete.mockRejectedValue(markedError("marker-in code, at host"));
		const logs = captureLogs();

		try {
			await azureDeleteBlob(VALID_KEY);
		} finally {
			logs.restore();
		}

		expect(logs.entries).toHaveLength(1);
		expect(JSON.stringify(logs.entries)).not.toContain("marker-in");
	});
});
