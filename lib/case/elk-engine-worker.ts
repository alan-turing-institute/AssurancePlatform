/**
 * ELK engine that runs the layout in a web worker, so a large case does not
 * freeze the page. The worker script is ELK's own, emitted by the bundler as a
 * separate file.
 */

import ELK from "elkjs/lib/elk-api";

export const engine = new ELK({
	workerFactory: () =>
		new Worker(new URL("elkjs/lib/elk-worker.min.js", import.meta.url)),
});
