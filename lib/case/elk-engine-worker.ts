/**
 * ELK engine that runs the layout in a web worker, so a large case does not
 * freeze the page. The worker script is ELK's own, emitted by the bundler as a
 * separate file.
 *
 * If the worker cannot start (its script fails to load, or it errors before
 * answering), the layout is run again on the calling thread and every later
 * layout stays there, so a layout never waits on a worker that will not reply.
 */

import ELK from "elkjs/lib/elk-api";
import type { ElkEngine } from "@/lib/case/elk-engine";

export function createWorkerEngine(
	makeWorker: () => Worker,
	loadFallback: () => Promise<ElkEngine>
): ElkEngine {
	const pending = new Set<(reason: Error) => void>();
	let elk: ElkEngine | undefined;
	let workerFailed = false;

	const failPending = (reason: Error) => {
		for (const reject of pending) {
			reject(reason);
		}
	};

	const start = (): ElkEngine =>
		new ELK({
			workerFactory: () => {
				const worker = makeWorker();
				const fail = () => {
					workerFailed = true;
					// Free the failed worker so it stops holding memory and computing.
					worker.terminate();
					failPending(new Error("The layout worker failed"));
				};
				worker.addEventListener("error", fail);
				worker.addEventListener("messageerror", fail);
				return worker;
			},
		});

	const layoutInWorker = (graph: Parameters<ElkEngine["layout"]>[0]) => {
		let rejectThis: (reason: Error) => void = () => undefined;
		const failure = new Promise<never>((_, reject) => {
			rejectThis = reject;
			pending.add(reject);
		});
		try {
			elk ??= start();
		} catch (error) {
			// The worker could not even be constructed.
			workerFailed = true;
			pending.delete(rejectThis);
			throw error;
		}
		return Promise.race([elk.layout(graph), failure]).finally(() => {
			pending.delete(rejectThis);
		});
	};

	return {
		async layout(graph) {
			if (!workerFailed) {
				try {
					return await layoutInWorker(graph);
				} catch (error) {
					if (!workerFailed) {
						throw error;
					}
				}
			}
			return (await loadFallback()).layout(graph);
		},
	};
}

export const engine = createWorkerEngine(
	() => new Worker(new URL("elkjs/lib/elk-worker.min.js", import.meta.url)),
	() => import("./elk-engine-bundled").then((m) => m.engine)
);
