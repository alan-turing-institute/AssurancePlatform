import type { ContextEntry } from "@/lib/schemas/context-entry";

/**
 * Whether two context entries are the same. A named entry is compared by its
 * fields, so the order of its keys does not matter (the database returns keys
 * in its own order); being a variable is part of what it is.
 */
function contextEntriesEqual(a: ContextEntry, b: ContextEntry): boolean {
	if (typeof a === "string" || typeof b === "string") {
		return a === b;
	}
	return (
		a.id === b.id &&
		a.name === b.name &&
		a.text === b.text &&
		a.value === b.value &&
		(a.variable === true) === (b.variable === true)
	);
}

/**
 * Compares two context lists entry by entry, in order.
 */
export function contextEqual(
	a: ContextEntry[] | undefined,
	b: ContextEntry[] | undefined
): boolean {
	if (a === b) {
		return true;
	}
	if (!(a || b)) {
		return true;
	}
	if (!(a && b)) {
		return false;
	}
	if (a.length !== b.length) {
		return false;
	}
	return a.every((entry, i) => {
		const other = b[i];
		return other !== undefined && contextEntriesEqual(entry, other);
	});
}
