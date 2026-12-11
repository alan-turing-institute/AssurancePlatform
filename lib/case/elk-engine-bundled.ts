/**
 * ELK engine that runs the layout on the calling thread. Used wherever there
 * is no web worker: the server, and unit tests.
 */

import ELK from "elkjs/lib/elk.bundled.js";

export const engine = new ELK();
