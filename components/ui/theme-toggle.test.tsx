import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ModeToggle } from "@/components/ui/theme-toggle";

const { setTheme } = vi.hoisted(() => ({ setTheme: vi.fn() }));

vi.mock("next-themes", () => ({
	useTheme: () => ({ setTheme }),
}));

beforeEach(() => {
	setTheme.mockClear();
});

const toggle = () => screen.getByRole("button", { name: "Toggle theme" });

async function openWith(user: ReturnType<typeof userEvent.setup>) {
	await user.click(toggle());
	await screen.findByRole("menu");
}

describe("ModeToggle", () => {
	it("is a button named Toggle theme", () => {
		render(<ModeToggle />);

		expect(toggle()).toBeInTheDocument();
	});

	it("opens a menu of Light, Dark and System, in that order, on click", async () => {
		const user = userEvent.setup();
		render(<ModeToggle />);

		await openWith(user);

		const names = screen
			.getAllByRole("menuitem")
			.map((item) => item.textContent);
		expect(names).toEqual(["Light", "Dark", "System"]);
	});

	it.each([["{Enter}"], [" "], ["{ArrowDown}"]])(
		"opens the menu from the keyboard with %j",
		async (key) => {
			const user = userEvent.setup();
			render(<ModeToggle />);
			toggle().focus();

			await user.keyboard(key);

			expect(await screen.findByRole("menu")).toBeInTheDocument();
		}
	);

	it.each([
		["Light", "light"],
		["Dark", "dark"],
		["System", "system"],
	])("choosing %s sets the theme to %s and closes the menu", async (label, theme) => {
		const user = userEvent.setup();
		render(<ModeToggle />);
		await openWith(user);

		await user.click(screen.getByRole("menuitem", { name: label }));

		expect(setTheme).toHaveBeenCalledExactlyOnceWith(theme);
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
	});

	it("moves between items with the arrow keys and chooses with Enter", async () => {
		const user = userEvent.setup();
		render(<ModeToggle />);
		toggle().focus();
		await user.keyboard("{ArrowDown}");
		await screen.findByRole("menu");

		await user.keyboard("{ArrowDown}");
		await user.keyboard("{ArrowDown}");
		await user.keyboard("{ArrowUp}");
		await user.keyboard("{Enter}");

		expect(setTheme).toHaveBeenCalledExactlyOnceWith("dark");
	});

	it("closes on Escape without changing the theme and returns focus to the button", async () => {
		const user = userEvent.setup();
		render(<ModeToggle />);
		await openWith(user);

		await user.keyboard("{Escape}");

		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
		expect(setTheme).not.toHaveBeenCalled();
		expect(toggle()).toHaveFocus();
	});
});
