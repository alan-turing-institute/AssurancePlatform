import type { UIMessageChunk } from "ai";

/**
 * A stream stage that turns a failure of the stream into the stream's own
 * `error` chunk. When the model's reply breaks after its first events have
 * been read (the size cap crossed, a dropped connection, the time limit), the
 * SDK errors the UI message stream, and the response built from it would break
 * instead of ending with an error the panel can show. Here a read error becomes
 * one `error` chunk holding `toText(error)`, and the stream then closes.
 * Chunks pass through as they came, at the pace the reader takes them, and a
 * cancel goes on to the stream underneath.
 */
export function inBandErrors(
	stream: ReadableStream<UIMessageChunk>,
	toText: (error: unknown) => string
): ReadableStream<UIMessageChunk> {
	const reader = stream.getReader();
	return new ReadableStream<UIMessageChunk>({
		async pull(controller) {
			try {
				const { done, value } = await reader.read();
				if (done) {
					controller.close();
				} else {
					controller.enqueue(value);
				}
			} catch (error) {
				controller.enqueue({ type: "error", errorText: toText(error) });
				controller.close();
			}
		},
		cancel: (reason) => reader.cancel(reason),
	});
}
