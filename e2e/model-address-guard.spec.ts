/**
 * The built server refuses to connect a user-supplied model address that
 * resolves to a private address. One test adds a connection whose name is
 * `localhost`, with a listener of its own behind it on this machine, and asks
 * the server to test it through the route a user reaches from Settings. The
 * answer must be the fixed refusal text, and the listener must see no
 * connection at all: a server whose address guard had stopped working would
 * reach the listener, even though the request would still fail at the
 * handshake. The listener takes connections on both the IPv4 and the IPv6
 * loopback address, because `localhost` may resolve to either first.
 *
 * A server whose guard is switched off gives the same answer and sees the same
 * zero connections, so a second test tells the two apart: a working guard
 * checks the address and answers that an `http:` address must use https, while
 * a switched-off one refuses every address with the not-reachable text before
 * it reads the address.
 */
import { createServer, type Server } from "node:net";
import {
	type APIRequestContext,
	expect,
	type TestInfo,
	test,
} from "@playwright/test";

const MODEL_PLUGIN = "tea.assistant";
const NOT_REACHABLE =
	"The model address could not be reached or is not allowed.";
const MUST_USE_HTTPS = "The model address must use https.";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

interface TestResult {
	message: string;
	ok: boolean;
}

/** Listens on every local address, IPv6 and IPv4 together where the host has IPv6. */
async function listenOnLoopback(
	listener: Server,
	wantedPort = 0
): Promise<number> {
	const listen = (host: string) =>
		new Promise<void>((resolve, reject) => {
			listener.once("error", reject);
			listener.listen(wantedPort, host, () => {
				listener.off("error", reject);
				resolve();
			});
		});
	try {
		await listen("::");
	} catch {
		await listen("127.0.0.1");
	}
	const address = listener.address();
	return typeof address === "object" && address ? address.port : 0;
}

/**
 * Switches the assistant plugin on, adds a connection to `baseUrl`, runs
 * `check` against the connection's test route, then removes the connection and
 * restores the plugin's state. The `try` starts as soon as the plugin is on, so
 * any later failure still restores it.
 */
async function withTestedConnection(
	request: APIRequestContext,
	baseUrl: string,
	check: (result: TestResult) => void
): Promise<void> {
	const plugins = await request.get("/api/user/plugins");
	expect(plugins.ok()).toBe(true);
	const { plugins: states } = (await plugins.json()) as {
		plugins: { enabled: boolean; pluginId: string }[];
	};
	const wasOn =
		states.find((state) => state.pluginId === MODEL_PLUGIN)?.enabled ?? false;
	let connectionId: string | undefined;
	try {
		if (!wasOn) {
			const turnedOn = await request.patch("/api/user/plugins", {
				data: { pluginId: MODEL_PLUGIN, enabled: true },
			});
			expect(turnedOn.ok()).toBe(true);
		}
		const created = await request.post("/api/user/models/connections", {
			data: { label: "Guard check", type: "OLLAMA", baseUrl },
		});
		expect(created.status()).toBe(201);
		connectionId = ((await created.json()) as { id: string }).id;

		const tested = await request.post(
			`/api/user/models/connections/${connectionId}/test`
		);
		expect(tested.status()).toBe(200);
		check((await tested.json()) as TestResult);
	} finally {
		if (connectionId) {
			await request.delete(`/api/user/models/connections/${connectionId}`);
		}
		if (!wasOn) {
			await request.patch("/api/user/plugins", {
				data: { pluginId: MODEL_PLUGIN, enabled: false },
			});
		}
	}
}

function serverIsOnThisMachine(info: TestInfo): boolean {
	const baseUrl = info.project.use.baseURL;
	return baseUrl ? LOOPBACK_HOSTS.has(new URL(baseUrl).hostname) : true;
}

test.describe("model address guard on the built server", () => {
	// Both tests switch the same plugin on and off for the same user.
	test.describe.configure({ mode: "serial" });

	let listener: Server;
	let connections = 0;
	let port = 0;

	test.beforeAll(async () => {
		listener = createServer((socket) => {
			connections += 1;
			socket.destroy();
		});
		port = await listenOnLoopback(listener);
	});

	test.afterAll(async () => {
		await new Promise<void>((resolve) => listener.close(() => resolve()));
	});

	test("refuses a name that resolves to this machine", async ({
		request,
	}, info) => {
		await withTestedConnection(
			request,
			`https://localhost:${port}`,
			(result) => {
				expect(result.ok).toBe(false);
				expect(result.message).toBe(NOT_REACHABLE);
			}
		);
		if (serverIsOnThisMachine(info)) {
			expect(connections).toBe(0);
		} else {
			info.annotations.push({
				type: "skipped assertion",
				description:
					"The server is on another host, so its connections cannot reach this test's listener.",
			});
		}
	});

	test("lets an operator-listed origin through the guarded connection to this machine", async ({
		request,
	}, info) => {
		// playwright.config.ts gives E2E_LISTED_MODEL_PORT, and starts the
		// server with that origin on TEA_MODELS_LOCAL_ADDRESSES, only when the
		// suite starts the server itself. A server reused from outside CI, or
		// one on another host, was never told about the origin.
		info.skip(
			!(process.env.E2E_LISTED_MODEL_PORT && serverIsOnThisMachine(info)),
			"The suite did not start the server with a listed address, or the server is on another host."
		);
		const listedPort = Number(process.env.E2E_LISTED_MODEL_PORT);
		const peers: { local: string | undefined }[] = [];
		const listed = createServer((socket) => {
			peers.push({ local: socket.localAddress });
			socket.destroy();
		});
		await listenOnLoopback(listed, listedPort);
		try {
			await withTestedConnection(
				request,
				`http://localhost:${listedPort}`,
				(result) => {
					expect(result.ok).toBe(false);
				}
			);
		} finally {
			await new Promise<void>((resolve) => listed.close(() => resolve()));
		}
		// The name `localhost` is not refused, because the operator listed it,
		// and a connection from this server reaches the listener on a loopback
		// address.
		expect(peers.length).toBeGreaterThan(0);
		for (const peer of peers) {
			expect(["127.0.0.1", "::1", "::ffff:127.0.0.1"]).toContain(peer.local);
		}
	});

	test("has its address guard switched on", async ({ request }) => {
		await withTestedConnection(
			request,
			"http://guard-switch-check.invalid",
			(result) => {
				expect(result.ok).toBe(false);
				expect(result.message).toBe(MUST_USE_HTTPS);
			}
		);
	});
});
