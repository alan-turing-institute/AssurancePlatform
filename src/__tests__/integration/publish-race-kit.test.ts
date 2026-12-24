import { rm } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { logger } from "@/lib/logger";
import { UPLOADS_DIR } from "@/lib/services/blob-storage-service";
import {
	collectErrorLogs,
	imageCopyProblems,
	publishedFileKeys,
	publishedScene,
} from "../utils/publish-race-kit";

/** The checks the publishing race tests rest on, shown to see what they claim to see. */

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

describe("collectErrorLogs", () => {
	it("collects a logged error and puts the log level back when stopped", () => {
		const levelBefore = process.env.LOG_LEVEL;
		const logs = collectErrorLogs();

		logger.error("a failure to collect");
		logs.stop();

		expect(logs.entries.map((entry) => entry.msg)).toEqual([
			"a failure to collect",
		]);
		expect(process.env.LOG_LEVEL).toBe(levelBefore);
	});
});

describe("imageCopyProblems", () => {
	it("reports a lost picture for the scene that owns it and for no other", async () => {
		const filesAtStart = await publishedFileKeys();
		const first = await publishedScene();
		const [firstPicture = ""] = [...(await publishedFileKeys())].filter(
			(key) => !filesAtStart.has(key)
		);
		const second = await publishedScene();
		const files = await publishedFileKeys();
		expect(firstPicture).not.toBe("");

		await rm(join(UPLOADS_DIR, firstPicture));

		expect(await imageCopyProblems(second, files)).toEqual([]);
		expect(await imageCopyProblems(first, files)).toEqual([
			`a published row points at ${firstPicture}, which is gone`,
		]);
	});
});
