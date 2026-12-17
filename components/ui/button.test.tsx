import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Link from "next/link";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { Button } from "@/components/ui/button";

describe("Button", () => {
	it("is a button named by its text", () => {
		render(<Button>Save</Button>);

		expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
	});

	it("is named by aria-label when it holds only an icon", () => {
		render(
			<Button aria-label="Close panel">
				<svg aria-hidden="true" />
			</Button>
		);

		expect(
			screen.getByRole("button", { name: "Close panel" })
		).toBeInTheDocument();
	});

	it("calls onClick once when clicked", async () => {
		const onClick = vi.fn();
		render(<Button onClick={onClick}>Go</Button>);

		await userEvent.click(screen.getByRole("button", { name: "Go" }));

		expect(onClick).toHaveBeenCalledTimes(1);
	});

	it.each(["{Enter}", " "])(
		"calls onClick once when %j is pressed with focus on it",
		async (key) => {
			const user = userEvent.setup();
			const onClick = vi.fn();
			render(<Button onClick={onClick}>Go</Button>);

			await user.tab();
			await user.keyboard(key);

			expect(onClick).toHaveBeenCalledTimes(1);
		}
	);

	it("is reported disabled, skipped by Tab and ignores clicks when disabled", async () => {
		const user = userEvent.setup();
		const onClick = vi.fn();
		render(
			<>
				<Button disabled onClick={onClick}>
					Locked
				</Button>
				<Button>Next</Button>
			</>
		);

		await user.click(screen.getByRole("button", { name: "Locked" }));
		await user.tab();

		expect(screen.getByRole("button", { name: "Locked" })).toBeDisabled();
		expect(screen.getByRole("button", { name: "Next" })).toHaveFocus();
		expect(onClick).not.toHaveBeenCalled();
	});

	it("submits its form when it has no type", async () => {
		const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
		render(
			<form onSubmit={onSubmit}>
				<Button>Send</Button>
			</form>
		);

		await userEvent.click(screen.getByRole("button", { name: "Send" }));

		expect(onSubmit).toHaveBeenCalledTimes(1);
	});

	it("does not submit its form when type is button", async () => {
		const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
		render(
			<form onSubmit={onSubmit}>
				<Button type="button">Peek</Button>
			</form>
		);

		await userEvent.click(screen.getByRole("button", { name: "Peek" }));

		expect(onSubmit).not.toHaveBeenCalled();
	});

	it("renders only a link, with the child's text and href, when asChild wraps a Link", () => {
		render(
			<Button asChild>
				<Link href="/dashboard">Dashboard</Link>
			</Button>
		);

		const link = screen.getByRole("link", { name: "Dashboard" });
		expect(link).toHaveAttribute("href", "/dashboard");
		expect(screen.queryByRole("button")).not.toBeInTheDocument();
	});

	it("reports pressed state as a toggle button", () => {
		render(<Button aria-pressed="true">Bold</Button>);

		expect(screen.getByRole("button", { name: "Bold", pressed: true })).toBeInTheDocument();
	});

	it("reports expanded state", () => {
		render(<Button aria-expanded="false">Menu</Button>);

		expect(
			screen.getByRole("button", { name: "Menu", expanded: false })
		).toBeInTheDocument();
	});

	it("takes its description from aria-describedby", () => {
		render(
			<>
				<Button aria-describedby="why">Publish</Button>
				<p id="why">Add a title first</p>
			</>
		);

		expect(
			screen.getByRole("button", { name: "Publish" })
		).toHaveAccessibleDescription("Add a title first");
	});

	it("takes a description from title", () => {
		render(<Button title="Shortcut: S">Save</Button>);

		expect(
			screen.getByRole("button", { name: "Save" })
		).toHaveAccessibleDescription("Shortcut: S");
	});

	it("lets a caller move focus to it through a ref", () => {
		const ref = createRef<HTMLButtonElement>();
		render(<Button ref={ref}>Return here</Button>);

		ref.current?.focus();

		expect(screen.getByRole("button", { name: "Return here" })).toHaveFocus();
	});

	it("stays in the Tab order and is reported disabled with aria-disabled", async () => {
		const user = userEvent.setup();
		render(<Button aria-disabled="true">Held</Button>);

		await user.tab();

		const button = screen.getByRole("button", { name: "Held" });
		expect(button).toHaveFocus();
		expect(button).toHaveAttribute("aria-disabled", "true");
		expect(button).not.toBeDisabled();
	});

	it("does not itself block the click when only aria-disabled is set", async () => {
		const user = userEvent.setup({ pointerEventsCheck: 0 });
		const onClick = vi.fn();
		render(
			<Button aria-disabled="true" onClick={onClick}>
				Held
			</Button>
		);

		await user.click(screen.getByRole("button", { name: "Held" }));

		expect(onClick).toHaveBeenCalledTimes(1);
	});
});
