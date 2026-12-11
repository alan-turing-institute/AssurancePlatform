/**
 * The built server refuses to connect a user-supplied model address that
 * resolves to a private address. The test adds a connection whose name is
 * `localhost`, with a listener of its own behind it on this machine, and asks
 * the server to test it through the route a user reaches from Settings. The
 * answer must be the fixed refusal text, and the listener must see no
 * connection at all: a server whose address guard had stopped working would
 * reach the listener, even though the request would still fail at the
 * handshake.
 */
import { createServer, type Server } from "node:net";
import { expect, test } from "@playwright/test";

const MODEL_PLUGIN = "tea.assistant";
const NOT_REACHABLE =
	"The model address could not be reached or is not allowed.";

test.describe("model address guard on the built server", () => {
	let listener: Server;
	let connections = 0;
	let port = 0;

	test.beforeAll(async () => {
		listener = createServer((socket) => {
			connections += 1;
			socket.destroy();
		});
		await new Promise<void>((resolve) =>
			listener.listen(0, "127.0.0.1", resolve)
		);
		const address = listener.address();
		port = typeof address === "object" && address ? address.port : 0;
	});

	test.afterAll(async () => {
		await new Promise<void>((resolve) => listener.close(() => resolve()));
	});

	test("refuses a name that resolves to this machine", async ({ request }) => {
		const plugins = await request.get("/api/user/plugins");
		expect(plugins.ok()).toBe(true);
		const { plugins: states } = (await plugins.json()) as {
			plugins: { enabled: boolean; pluginId: string }[];
		};
		const wasOn =
			states.find((state) => state.pluginId === MODEL_PLUGIN)?.enabled ?? false;
		if (!wasOn) {
			const turnedOn = await request.patch("/api/user/plugins", {
				data: { pluginId: MODEL_PLUGIN, enabled: true },
			});
			expect(turnedOn.ok()).toBe(true);
		}

		const created = await request.post("/api/user/models/connections", {
			data: {
				label: "Guard check",
				type: "OLLAMA",
				baseUrl: `https://localhost:${port}`,
			},
		});
		expect(created.status()).toBe(201);
		const { id } = (await created.json()) as { id: string };

		try {
			const tested = await request.post(
				`/api/user/models/connections/${id}/test`
			);
			expect(tested.status()).toBe(200);
			const result = (await tested.json()) as { message: string; ok: boolean };
			expect(result.ok).toBe(false);
			expect(result.message).toBe(NOT_REACHABLE);
			expect(connections).toBe(0);
		} finally {
			await request.delete(`/api/user/models/connections/${id}`);
			if (!wasOn) {
				await request.patch("/api/user/plugins", {
					data: { pluginId: MODEL_PLUGIN, enabled: false },
				});
			}
		}
	});
});
