/** The running engine's own wording for formatting a date that does not exist. */
export function invalidDateReason(): string {
	try {
		new Date(Number.NaN).toISOString();
	} catch (error) {
		if (error instanceof Error) {
			return error.message;
		}
	}
	throw new Error("formatting an invalid date did not fail");
}
