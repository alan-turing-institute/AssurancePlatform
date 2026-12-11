/**
 * Chooses how ELK layouts are computed. In a browser with web workers the
 * layout runs in a worker; elsewhere (server rendering, tests) it runs on the
 * calling thread. Each engine is loaded on first use, so importing this
 * module does not pull ELK into a page's JavaScript.
 */

import type { ElkNode } from "elkjs/lib/elk-api";

export interface ElkEngine {
	layout(graph: ElkNode): Promise<ElkNode>;
}

let enginePromise: Promise<ElkEngine> | undefined;

// A browser page has both a window and workers. A server runtime can define
// Worker without being a browser, so Worker alone does not decide.
function inBrowserWithWorkers(): boolean {
	return typeof window !== "undefined" && typeof Worker !== "undefined";
}

export function getElkEngine(): Promise<ElkEngine> {
	if (!enginePromise) {
		const loading = inBrowserWithWorkers()
			? import("./elk-engine-worker").then((m) => m.engine)
			: import("./elk-engine-bundled").then((m) => m.engine);
		// A failed load is not kept, so the next layout tries again.
		loading.catch(() => {
			if (enginePromise === loading) {
				enginePromise = undefined;
			}
		});
		enginePromise = loading;
	}
	return enginePromise;
}
