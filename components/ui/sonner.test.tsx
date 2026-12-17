import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Toaster } from "@/components/ui/sonner";
import { toastError, toastInfo, toastSuccess } from "@/lib/toast";

// The shared setup replaces the toast helpers; these tests raise real toasts.
vi.unmock("@/lib/toast");

const themeState = vi.hoisted(() => ({ theme: "light" as string | undefined }));
vi.mock("next-themes", () => ({
	useTheme: () => ({ theme: themeState.theme }),
}));

const region = () => screen.getByRole("region", { name: /Notifications/ });

describe("Toaster", () => {
	beforeEach(() => {
		themeState.theme = "light";
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("renders a notifications region that is a polite live region", () => {
		render(<Toaster />);

		expect(region()).toHaveAccessibleName("Notifications alt+T");
		expect(region()).toHaveAttribute("aria-live", "polite");
	});

	it.each([
		["error", toastError],
		["success", toastSuccess],
	])("shows an %s toast with its message and description", async (kind, raise) => {
		render(<Toaster />);

		act(() => {
			raise(`Message ${kind}`, `Detail ${kind}`);
		});

		expect(await screen.findByText(`Message ${kind}`)).toBeInTheDocument();
		expect(screen.getByText(`Detail ${kind}`)).toBeInTheDocument();
		expect(region()).toContainElement(screen.getByText(`Message ${kind}`));
	});

	it("shows an information toast", async () => {
		render(<Toaster />);

		act(() => {
			toastInfo("Heads up");
		});

		expect(await screen.findByText("Heads up")).toBeInTheDocument();
	});

	it("removes a toast by itself after about four seconds", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		render(<Toaster />);
		act(() => {
			toastSuccess("Fleeting");
		});
		expect(await screen.findByText("Fleeting")).toBeInTheDocument();

		await act(async () => {
			await vi.advanceTimersByTimeAsync(3000);
		});
		expect(screen.getByText("Fleeting")).toBeInTheDocument();

		await act(async () => {
			await vi.advanceTimersByTimeAsync(2500);
		});
		expect(screen.queryByText("Fleeting")).not.toBeInTheDocument();
	});

	it("keeps a toast for the duration the caller gives", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		render(<Toaster />);
		act(() => {
			toastInfo("Lingering", { duration: 10_000 });
		});
		expect(await screen.findByText("Lingering")).toBeInTheDocument();

		await act(async () => {
			await vi.advanceTimersByTimeAsync(6000);
		});

		expect(screen.getByText("Lingering")).toBeInTheDocument();
	});

	it("moves focus to the notifications region on Alt+T", async () => {
		const user = userEvent.setup();
		render(<Toaster />);
		act(() => {
			toastSuccess("Focus me");
		});
		await screen.findByText("Focus me");

		await user.keyboard("{Alt>}t{/Alt}");

		expect(region()).toContainElement(document.activeElement as HTMLElement);
	});

	it("follows the system's dark setting when the app has no theme choice", async () => {
		themeState.theme = undefined;
		const spy = vi.spyOn(window, "matchMedia").mockImplementation(
			(query) =>
				({
					matches: true,
					media: query,
					addEventListener: vi.fn(),
					removeEventListener: vi.fn(),
				}) as unknown as MediaQueryList
		);
		try {
			render(<Toaster />);
			act(() => {
				toastSuccess("System themed");
			});
			await screen.findByText("System themed");

			expect(region().querySelector("[data-sonner-theme]")).toHaveAttribute(
				"data-sonner-theme",
				"dark"
			);
		} finally {
			spy.mockRestore();
		}
	});

	it.each(["dark", "light"])(
		"follows the app's %s theme setting",
		async (theme) => {
			themeState.theme = theme;
			render(<Toaster />);
			act(() => {
				toastSuccess(`Themed ${theme}`);
			});
			await screen.findByText(`Themed ${theme}`);

			// Sonner exposes the theme only as an attribute on its list element.
			expect(region().querySelector("[data-sonner-theme]")).toHaveAttribute(
				"data-sonner-theme",
				theme
			);
		}
	);
});
