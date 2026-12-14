import type { UIMessageChunk } from "ai";
import { describe, expect, it } from "vitest";
import { inBandErrors } from "@/lib/plugins/assistant/in-band-errors";

const text = (delta: string): UIMessageChunk => ({
	type: "text-delta",
	id: "t1",
	delta,
});

async function drain(
	stream: ReadableStream<UIMessageChunk>
): Promise<UIMessageChunk[]> {
	const seen: UIMessageChunk[] = [];
	for await (const chunk of stream) {
		seen.push(chunk);
	}
	return seen;
}

describe("inBandErrors", () => {
	it("passes the chunks of a healthy stream through unchanged", async () => {
		const chunks = [text("a"), text("b")];
		const source = new ReadableStream<UIMessageChunk>({
			start(controller) {
				for (const chunk of chunks) {
					controller.enqueue(chunk);
				}
				controller.close();
			},
		});
		expect(await drain(inBandErrors(source, () => "never"))).toEqual(chunks);
	});

	it("ends a stream that fails with one error chunk and a clean close", async () => {
		const source = new ReadableStream<UIMessageChunk>({
			start(controller) {
				controller.enqueue(text("a"));
			},
			pull(controller) {
				controller.error(new Error("secret detail"));
			},
		});
		const seen = await drain(
			inBandErrors(source, (error) => `shown: ${(error as Error).message}`)
		);
		expect(seen).toEqual([
			text("a"),
			{ type: "error", errorText: "shown: secret detail" },
		]);
	});

	it("passes a cancel on to the stream underneath", async () => {
		let reason: unknown;
		const source = new ReadableStream<UIMessageChunk>({
			cancel(why) {
				reason = why;
			},
		});
		await inBandErrors(source, () => "never").cancel("stopped");
		expect(reason).toBe("stopped");
	});

	it("does not call toText or enqueue when a stop arrives during a read", async () => {
		let fail: (error: unknown) => void = () => undefined;
		const source = new ReadableStream<UIMessageChunk>({
			pull: () =>
				new Promise<void>((_resolve, reject) => {
					fail = reject;
				}),
		});
		const calls: unknown[] = [];
		const stream = inBandErrors(source, (error) => {
			calls.push(error);
			return "shown";
		});
		const reader = stream.getReader();
		const pending = reader.read();
		await new Promise((resolve) => setTimeout(resolve, 0));
		await reader.cancel("stopped");
		fail(new Error("late"));
		expect((await pending).done).toBe(true);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(calls).toEqual([]);
	});

	it("closes quietly when the source fails after its finish chunk", async () => {
		const finish: UIMessageChunk = { type: "finish" };
		const source = new ReadableStream<UIMessageChunk>({
			start(controller) {
				controller.enqueue(text("a"));
				controller.enqueue(finish);
			},
			pull(controller) {
				controller.error(new Error("late"));
			},
		});
		const seen = await drain(inBandErrors(source, () => "never"));
		expect(seen).toEqual([text("a"), finish]);
	});
});
