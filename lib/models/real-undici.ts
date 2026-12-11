import { createRequire } from "node:module";
import path from "node:path";

/**
 * The installed `undici` package, loaded from its own file instead of by name.
 *
 * Some runtimes answer the name `undici` with a copy built into the runtime,
 * and that copy ignores the custom connection lookup the address guard relies
 * on. A file path cannot resolve to a built-in module, so the package that is
 * installed in `node_modules` is the one that runs. The path is found from the
 * package's own `package.json`, which no runtime substitutes, and is relative
 * to the working directory because the standalone server starts there and
 * bundled code has no reliable location of its own.
 */
type Undici = typeof import("undici");

function loadUndici(): Undici {
	const fromWorkingDirectory = createRequire(
		path.join(process.cwd(), "package.json")
	);
	const packageFile = fromWorkingDirectory.resolve("undici/package.json");
	if (!path.isAbsolute(packageFile)) {
		throw new Error("undici was not found as an installed package");
	}
	return fromWorkingDirectory(
		path.join(path.dirname(packageFile), "index.js")
	) as Undici;
}

const undici = loadUndici();

export const Agent: Undici["Agent"] = undici.Agent;
export type Agent = InstanceType<Undici["Agent"]>;
export const fetch: Undici["fetch"] = undici.fetch;
