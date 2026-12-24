import diagnosticsChannel from "node:diagnostics_channel";
import { GuardedFetchError, guardedFetch } from "@/lib/models/guarded-fetch";
import { lookupReturning } from "@/src/__tests__/utils/model-adversarial-kit";

/**
 * One guarded request to `https://localhost:<port>/v1/models`, made in its own
 * process so that the certificate authorities it trusts can be set from the
 * environment before it starts. The port is the only argument. The result is
 * printed as one line of JSON after a mark, because the logger writes JSON to
 * the same stream.
 */

export type ResultMark = "TEA_HOST_NAME_RESULT ";

export type HostNameResult =
	| { status: number }
	| { code: string; connectErrorCodes: string[] };

const MARK: ResultMark = "TEA_HOST_NAME_RESULT ";

async function requestOnce(port: string): Promise<HostNameResult> {
	const connectErrorCodes: string[] = [];
	diagnosticsChannel.subscribe(
		"undici:client:connectError",
		(message: unknown) => {
			const { error, connectParams } = message as {
				error?: NodeJS.ErrnoException;
				connectParams?: { host?: string };
			};
			if (connectParams?.host === `localhost:${port}`) {
				connectErrorCodes.push(String(error?.code));
			}
		}
	);
	try {
		const response = await guardedFetch(
			`https://localhost:${port}/v1/models`,
			{ headers: { authorization: "Bearer sk-host-name-SECRET" } },
			{ lookup: lookupReturning("127.0.0.1"), timeoutMs: 10_000 }
		);
		await response.text();
		return { status: response.status };
	} catch (error) {
		const code =
			error instanceof GuardedFetchError ? error.code : String(error);
		return { code, connectErrorCodes };
	}
}

async function main(): Promise<void> {
	const result = await requestOnce(process.argv[2] ?? "");
	process.stdout.write(`${MARK}${JSON.stringify(result)}\n`);
}

main();
