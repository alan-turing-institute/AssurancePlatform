/**
 * Bespoke structured logger — no vendor SDK, one JSON line per entry on
 * stdout. Runs in every runtime our code runs in: Node server code
 * (services, routes), and the browser (components, hooks, store). Deliberately
 * not imported from `proxy.ts` (Node runtime too, but on the request-hot
 * path — see AGENTS.md's Logging section). See the "TEA — Structured
 * logging & OpenTelemetry" issue's Design (G0) section for the rationale.
 *
 * `setLogSink`/`resetLogSink` are the single seam: the post-1.0
 * `instrumentation.ts` swaps the sink for the OpenTelemetry logs bridge
 * without touching any call site, and tests capture entries through the
 * sink instead of spying on `console.*`.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

/**
 * `ts`/`level`/`msg` are always the emitter's own values — nothing a caller
 * passes via `bindings` or per-call `fields` can change them. `component` is
 * reserved too, but its one legitimate source is `bindings` (set at
 * `createLogger`/`child()` creation); a per-call `fields.component` can't
 * override it. In every case, a caller-supplied value that collides with a
 * reserved key is kept, not dropped — under `caller_<key>`, with further
 * `caller_` prefixes while that name is in use — so `emit` never silently
 * discards data. See `namespaceReservedKeys`.
 */
export type LogEntry = {
	ts: string;
	level: LogLevel;
	msg: string;
} & Record<string, unknown>;

export interface Logger {
	/** Returns a logger whose entries also carry `bindings`. */
	child(bindings: Record<string, unknown>): Logger;
	debug(message: string, fields?: Record<string, unknown>): void;
	error(message: string, fields?: Record<string, unknown>): void;
	info(message: string, fields?: Record<string, unknown>): void;
	warn(message: string, fields?: Record<string, unknown>): void;
}

type LogSink = (entry: LogEntry) => void;

const LEVEL_ORDER: Record<LogLevel, number> = {
	debug: 10,
	info: 20,
	warn: 30,
	error: 40,
};

/** Above every real level — nothing is emitted when the threshold is this. */
const SILENT_THRESHOLD = 100;

let sink: LogSink | null = null;

function hasNodeStdoutWrite(): boolean {
	return (
		typeof process !== "undefined" &&
		typeof process.stdout?.write === "function"
	);
}

/**
 * `JSON.stringify` replacer: renders any `BigInt` that reached this point as
 * a string (values are also converted earlier in `serialiseValue`, but this
 * is the last line of defence for anything that bypassed it — e.g. a BigInt
 * nested inside a non-plain-object class instance) and breaks reference
 * cycles with a `"[Circular]"` marker. `serialiseFields` already breaks
 * cycles among plain objects/arrays before an entry is built; this replacer
 * additionally covers class instances and Maps/Sets, which `serialiseValue`
 * deliberately passes through unchanged.
 */
function jsonReplacer(): (key: string, value: unknown) => unknown {
	const seen = new WeakSet<object>();
	return (_key: string, value: unknown): unknown => {
		if (typeof value === "bigint") {
			return value.toString();
		}
		if (typeof value === "object" && value !== null) {
			if (seen.has(value)) {
				return "[Circular]";
			}
			seen.add(value);
		}
		return value;
	};
}

/**
 * Never throws: an entry that still can't be stringified (the replacer
 * above should prevent this, but a getter that throws or similar is always
 * possible) falls back to a minimal line carrying `msg` and a
 * `serialisationError` field instead of dropping the entry entirely.
 */
function stringifyEntry(entry: LogEntry): string {
	try {
		return JSON.stringify(entry, jsonReplacer());
	} catch {
		return JSON.stringify({
			ts: entry.ts,
			level: entry.level,
			msg: entry.msg,
			serialisationError: "Failed to serialise log entry",
		});
	}
}

/**
 * Default sink: JSON on `process.stdout` when it exists (Node), otherwise
 * `console[level]` (Next.js edge runtime / browser). Checked at call time,
 * not import time, so the same module serves every runtime.
 */
function defaultSink(entry: LogEntry): void {
	const line = stringifyEntry(entry);
	if (hasNodeStdoutWrite()) {
		process.stdout.write(`${line}\n`);
		return;
	}
	console[entry.level](line);
}

/** Installs a replacement sink — the OpenTelemetry seam, and the test seam. */
export function setLogSink(fn: LogSink): void {
	sink = fn;
}

/** Restores the default stdout/console sink. */
export function resetLogSink(): void {
	sink = null;
}

function isValidLevel(value: string | undefined): value is LogLevel {
	return (
		value === "debug" ||
		value === "info" ||
		value === "warn" ||
		value === "error"
	);
}

/**
 * Threshold is read fresh on every call (not cached at import time) so it
 * follows whatever `LOG_LEVEL`/`NODE_ENV` are at the moment of the call —
 * this is what lets tests toggle it with plain `process.env` writes.
 */
function currentThreshold(): number {
	const env = typeof process === "undefined" ? undefined : process.env;
	const configured = env?.LOG_LEVEL;
	if (isValidLevel(configured)) {
		return LEVEL_ORDER[configured];
	}
	if (env?.NODE_ENV === "test") {
		return SILENT_THRESHOLD;
	}
	return LEVEL_ORDER.info;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (value === null || typeof value !== "object") {
		return false;
	}
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

/**
 * Prisma's codes for a connection that failed: rejected credentials,
 * unreachable server, missing database, denied access and closed connection.
 * The text of these errors can name the database's address and account.
 */
const CONNECTION_FAILURE_CODES = new Set([
	"P1000",
	"P1001",
	"P1003",
	"P1010",
	"P1017",
]);

/** A stack line that points at a position in a file. */
const STACK_FRAME = /^\s+at .*:\d+:\d+\)?$/;

/** The error's code when it reports a failed connection. Never throws. */
function connectionFailureCode(error: Error): string | undefined {
	try {
		const { code } = error as { code?: unknown };
		return typeof code === "string" && CONNECTION_FAILURE_CODES.has(code)
			? code
			: undefined;
	} catch {
		return undefined;
	}
}

/**
 * For a failed database connection, the message is replaced and the stack is
 * cut down to its frames, since the message is repeated at the head of the
 * stack and can run over several lines.
 */
function serialiseError(error: Error): Record<string, unknown> {
	const code = connectionFailureCode(error);
	if (code === undefined) {
		return { name: error.name, message: error.message, stack: error.stack };
	}
	const stack: unknown = error.stack;
	return {
		name: error.name,
		code,
		message: "Database connection failed",
		...(typeof stack === "string" && {
			stack: stack
				.split("\n")
				.filter((line) => STACK_FRAME.test(line))
				.join("\n"),
		}),
	};
}

/**
 * Serialises `Error` instances anywhere in a value to `{name, message,
 * stack}` (see `serialiseError`), and `BigInt`s to strings (`JSON.stringify`
 * throws on a raw `BigInt`, and there's no upside to waiting for the sink to
 * find that out).
 */
function serialiseValue(value: unknown, seen: WeakSet<object>): unknown {
	if (typeof value === "bigint") {
		return value.toString();
	}
	if (value instanceof Error) {
		return serialiseError(value);
	}
	if (Array.isArray(value)) {
		return value.map((item) => serialiseValue(item, seen));
	}
	if (isPlainObject(value)) {
		if (seen.has(value)) {
			return "[Circular]";
		}
		seen.add(value);
		const result: Record<string, unknown> = {};
		for (const [key, val] of Object.entries(value)) {
			setOwnKey(result, key, serialiseValue(val, seen));
		}
		return result;
	}
	return value;
}

/**
 * Sets an own key on `target`. A plain assignment to `__proto__` would change
 * the object's prototype and lose the value from the entry.
 */
function setOwnKey(
	target: Record<string, unknown>,
	key: string,
	value: unknown
): void {
	if (key === "__proto__") {
		Object.defineProperty(target, key, {
			value,
			enumerable: true,
			writable: true,
			configurable: true,
		});
		return;
	}
	target[key] = value;
}

function serialiseFields(
	fields: Record<string, unknown>
): Record<string, unknown> {
	const seen = new WeakSet<object>();
	const result: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(fields)) {
		setOwnKey(result, key, serialiseValue(value, seen));
	}
	return result;
}

const RESERVED_LOGGER_KEYS = ["ts", "level", "msg", "component"] as const;

/**
 * Renames any of `keys` that are present in `fields` to `caller_<key>`, so
 * the entry's own reserved values can be written afterwards without a
 * caller value silently overwriting them — and without silently dropping
 * the caller's original value either. When `caller_<key>` is in use too,
 * further `caller_` prefixes are added until the name is free. Returns
 * `fields` unchanged (same reference) when none of `keys` are present.
 */
export function namespaceReservedKeys(
	fields: Record<string, unknown>,
	keys: readonly string[]
): Record<string, unknown> {
	let result = fields;
	for (const key of keys) {
		if (key in result) {
			if (result === fields) {
				result = { ...fields };
			}
			let name = `caller_${key}`;
			while (name in result) {
				name = `caller_${name}`;
			}
			result[name] = result[key];
			delete result[key];
		}
	}
	return result;
}

function emit(
	level: LogLevel,
	bindings: Record<string, unknown>,
	message: string,
	fields?: Record<string, unknown>
): void {
	try {
		if (LEVEL_ORDER[level] < currentThreshold()) {
			return;
		}
		// `component` is bindings' one legitimate reserved key (from `child()`),
		// so only ts/level/msg are namespaced here — a real bound component must
		// survive into the entry. Per-call fields have no legitimate reserved
		// key at all, so all four are namespaced there.
		const safeBindings = namespaceReservedKeys(serialiseFields(bindings), [
			"ts",
			"level",
			"msg",
		]);
		const safeFields = fields
			? namespaceReservedKeys(serialiseFields(fields), RESERVED_LOGGER_KEYS)
			: {};
		const entry: LogEntry = {
			...safeBindings,
			...safeFields,
			ts: new Date().toISOString(),
			level,
			msg: message,
		};
		(sink ?? defaultSink)(entry);
	} catch {
		// Never throw from the logger.
	}
}

function createLogger(bindings: Record<string, unknown>): Logger {
	return {
		debug: (message, fields) => emit("debug", bindings, message, fields),
		info: (message, fields) => emit("info", bindings, message, fields),
		warn: (message, fields) => emit("warn", bindings, message, fields),
		error: (message, fields) => emit("error", bindings, message, fields),
		child: (childBindings) => createLogger({ ...bindings, ...childBindings }),
	};
}

export const logger: Logger = createLogger({});
