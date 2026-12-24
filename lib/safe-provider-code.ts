// An outside service's own error text can name people, accounts and hosts, so
// only its short error code is reported, and only when that code looks like a
// code.
const PROVIDER_CODE_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

export function safeProviderCode(code: unknown): string | undefined {
	return typeof code === "string" && PROVIDER_CODE_PATTERN.test(code)
		? code
		: undefined;
}
