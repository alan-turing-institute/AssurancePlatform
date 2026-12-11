import type { Page } from "@playwright/test";
import { expect, test } from "./helpers/auth";
import { openCase } from "./helpers/case-keyboard";

/**
 * Case layouts are computed in a web worker, with the calling-thread engine
 * as a fallback. The fallback keeps every other canvas test green when the
 * worker never starts, so this spec checks the worker directly.
 *
 * Chunk file names change with every build, so the engine is recognised by
 * what a script contains. ELK's layout algorithms carry the option id
 * `org.eclipse.elk.layered`; ELK's page-side API carries `workerFactory`.
 * The worker's script holds the algorithms alone and the page's own chunks
 * hold the API alone. The calling-thread engine is the one file that holds
 * both, because it bundles the algorithms next to the API.
 */
const ALGORITHMS = "org.eclipse.elk.layered";
const API = "workerFactory";

interface ScriptSurvey {
	algorithmsAlone: number;
	apiAlone: number;
	callingThreadEngine: number;
	workers: number;
}

function surveyScripts(page: Page): () => Promise<ScriptSurvey> {
	const survey: ScriptSurvey = {
		algorithmsAlone: 0,
		apiAlone: 0,
		callingThreadEngine: 0,
		workers: 0,
	};
	const reads: Promise<void>[] = [];
	page.on("worker", () => {
		survey.workers += 1;
	});
	page.on("response", (response) => {
		// A script the worker pulls in is not typed as a script on the page.
		if (!new URL(response.url()).pathname.endsWith(".js")) {
			return;
		}
		reads.push(
			response.text().then(
				(body) => {
					const algorithms = body.includes(ALGORITHMS);
					const api = body.includes(API);
					if (algorithms && api) {
						survey.callingThreadEngine += 1;
					} else if (algorithms) {
						survey.algorithmsAlone += 1;
					} else if (api) {
						survey.apiAlone += 1;
					}
				},
				() => undefined
			)
		);
	});
	return async () => {
		await Promise.all(reads);
		return survey;
	};
}

test("a case is laid out in a web worker, not on the calling thread", async ({
	page,
}) => {
	const survey = surveyScripts(page);
	await openCase(page, "Simple Case");
	// The layout has finished once the canvas shows its nodes.
	await page.waitForLoadState("networkidle");

	const seen = await survey();
	expect(seen.workers).toBeGreaterThan(0);
	expect(seen.callingThreadEngine).toBe(0);
	// Both halves were recognised, so the checks above cannot pass because a
	// marker string no longer matches anything.
	expect(seen.apiAlone).toBeGreaterThan(0);
	expect(seen.algorithmsAlone).toBeGreaterThan(0);
});
