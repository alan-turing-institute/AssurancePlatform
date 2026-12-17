import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import { captureLogs } from "../../src/__tests__/helpers/capture-logs";

function Bomb({ explode }: { explode: boolean }) {
	if (explode) {
		throw new Error("kaboom");
	}
	return <p>All fine</p>;
}

function Page({ fallback }: { fallback?: React.ReactNode }) {
	const [explode, setExplode] = useState(false);
	return (
		<>
			<button onClick={() => setExplode(true)} type="button">
				Break it
			</button>
			<button onClick={() => setExplode(false)} type="button">
				Mend it
			</button>
			<button type="button">Other control</button>
			<ErrorBoundary fallback={fallback}>
				<Bomb explode={explode} />
			</ErrorBoundary>
		</>
	);
}

beforeEach(() => {
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("ErrorBoundary", () => {
	it("shows the wrapped content unchanged when nothing throws", () => {
		render(
			<ErrorBoundary fallback={<p>Fallback</p>}>
				<Bomb explode={false} />
			</ErrorBoundary>
		);

		expect(screen.getByText("All fine")).toBeInTheDocument();
		expect(screen.queryByText("Fallback")).not.toBeInTheDocument();
	});

	it("shows the given fallback in place of content that throws, and the rest of the page works", async () => {
		const user = userEvent.setup();
		render(<Page fallback={<p>Custom fallback</p>} />);

		await user.click(screen.getByRole("button", { name: "Break it" }));

		expect(screen.getByText("Custom fallback")).toBeInTheDocument();
		expect(screen.queryByText("All fine")).not.toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Other control" }));
		expect(
			screen.getByRole("button", { name: "Mend it" })
		).toBeInTheDocument();
	});

	it("says something went wrong when no fallback is given", () => {
		render(
			<ErrorBoundary>
				<Bomb explode />
			</ErrorBoundary>
		);

		expect(screen.getByText("Something went wrong.")).toBeInTheDocument();
	});

	it("keeps showing the fallback after the cause is removed", async () => {
		const user = userEvent.setup();
		render(<Page fallback={<p>Custom fallback</p>} />);
		await user.click(screen.getByRole("button", { name: "Break it" }));

		await user.click(screen.getByRole("button", { name: "Mend it" }));

		expect(screen.getByText("Custom fallback")).toBeInTheDocument();
		expect(screen.queryByText("All fine")).not.toBeInTheDocument();
	});

	it("shows content again when the boundary is mounted anew", () => {
		const { rerender } = render(
			<ErrorBoundary key="a" fallback={<p>Custom fallback</p>}>
				<Bomb explode />
			</ErrorBoundary>
		);
		expect(screen.getByText("Custom fallback")).toBeInTheDocument();

		rerender(
			<ErrorBoundary key="b" fallback={<p>Custom fallback</p>}>
				<Bomb explode={false} />
			</ErrorBoundary>
		);

		expect(screen.getByText("All fine")).toBeInTheDocument();
	});

	it("shows what fallbackRender returns, given the error, in place of the fallback", () => {
		render(
			<ErrorBoundary
				fallback={<p>Plain fallback</p>}
				fallbackRender={({ error }) => <p>Failed: {error.message}</p>}
			>
				<Bomb explode />
			</ErrorBoundary>
		);

		expect(screen.getByText("Failed: kaboom")).toBeInTheDocument();
		expect(screen.queryByText("Plain fallback")).not.toBeInTheDocument();
	});

	it("shows the content again when the fallbackRender reset is used after the cause is removed", async () => {
		const user = userEvent.setup();
		let explode = true;
		function Flaky() {
			return <Bomb explode={explode} />;
		}
		render(
			<ErrorBoundary
				fallbackRender={({ reset }) => (
					<button onClick={reset} type="button">
						Retry
					</button>
				)}
			>
				<Flaky />
			</ErrorBoundary>
		);
		explode = false;

		await user.click(screen.getByRole("button", { name: "Retry" }));

		expect(screen.getByText("All fine")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
	});

	it("writes the caught error to the log with the component stack and sends no request", () => {
		const fetchSpy = vi.fn();
		vi.stubGlobal("fetch", fetchSpy);
		const logs = captureLogs();
		try {
			render(
				<ErrorBoundary>
					<Bomb explode />
				</ErrorBoundary>
			);
		} finally {
			logs.restore();
			vi.unstubAllGlobals();
		}

		const entry = logs.entries.find((e) => e.level === "error");
		expect(entry).toBeDefined();
		expect(entry?.msg).toBe("Error boundary caught an error");
		expect(entry?.component).toBe("error-boundary");
		expect(JSON.stringify(entry)).toContain("kaboom");
		expect(String(entry?.componentStack)).toContain("Bomb");
		expect(fetchSpy).not.toHaveBeenCalled();
	});
});
