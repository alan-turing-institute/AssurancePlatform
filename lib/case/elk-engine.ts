/**
 * Chooses how ELK layouts are computed. Where web workers exist (the browser)
 * the layout runs in a worker; elsewhere (server rendering, tests) it runs on
 * the calling thread. Each engine is loaded on first use, so importing this
 * module does not pull ELK into a page's JavaScript.
 */

import type { ElkNode } from "elkjs/lib/elk-api";

export interface ElkEngine {
	layout(graph: ElkNode): Promise<ElkNode>;
}

let enginePromise: Promise<ElkEngine> | undefined;

export function getElkEngine(): Promise<ElkEngine> {
	if (!enginePromise) {
		enginePromise =
			typeof Worker === "undefined"
				? import("./elk-engine-bundled").then((m) => m.engine)
				: import("./elk-engine-worker").then((m) => m.engine);
	}
	return enginePromise;
}
