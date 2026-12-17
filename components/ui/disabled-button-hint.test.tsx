import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { DisabledButtonHint } from "@/components/ui/disabled-button-hint";

type Props = React.ComponentProps<typeof DisabledButtonHint>;

function renderButton(props: Props = {}) {
	return render(
		<DisabledButtonHint {...props}>Delete</DisabledButtonHint>
	);
}

const button = () => screen.getByRole("button", { name: "Delete" });

describe("DisabledButtonHint when disabled", () => {
	it("is still reached by Tab and can take focus", async () => {
		const user = userEvent.setup();
		renderButton({ disabled: true });

		await user.tab();

		expect(button()).toHaveFocus();
	});

	it("reports aria-disabled without the native disabled state", () => {
		renderButton({ disabled: true });

		expect(button()).toHaveAttribute("aria-disabled", "true");
		expect(button()).not.toHaveAttribute("disabled");
	});

	it("ignores a pointer click", async () => {
		const user = userEvent.setup();
		const onClick = vi.fn();
		renderButton({ disabled: true, onClick });

		await user.click(button());

		expect(onClick).not.toHaveBeenCalled();
	});

	it("ignores Enter and Space", async () => {
		const user = userEvent.setup();
		const onClick = vi.fn();
		renderButton({ disabled: true, onClick });
		await user.tab();

		await user.keyboard("{Enter}");
		await user.keyboard(" ");

		expect(onClick).not.toHaveBeenCalled();
	});

	it("does not submit its form", async () => {
		const user = userEvent.setup();
		const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
		render(
			<form onSubmit={onSubmit}>
				<DisabledButtonHint disabled type="submit">
					Delete
				</DisabledButtonHint>
			</form>
		);

		await user.click(button());
		await user.keyboard("{Enter}");

		expect(onSubmit).not.toHaveBeenCalled();
	});

	it("describes itself with exactly the reason", () => {
		renderButton({ disabled: true, disabledReason: "You do not own this." });

		expect(button()).toHaveAccessibleDescription("You do not own this.");
	});

	it("keeps the reason out of its own name", () => {
		renderButton({ disabled: true, disabledReason: "You do not own this." });

		expect(button()).toHaveAccessibleName("Delete");
	});

	it("has no description and no hidden text without a reason", () => {
		const { container } = renderButton({ disabled: true });

		expect(button()).not.toHaveAttribute("aria-describedby");
		expect(button()).toHaveAccessibleDescription("");
		expect(container.querySelectorAll("span")).toHaveLength(0);
	});

	it("uses the id the caller gave for the reason link", () => {
		renderButton({
			disabled: true,
			disabledReason: "Not allowed.",
			id: "delete-it",
		});

		expect(button()).toHaveAttribute("id", "delete-it");
		expect(button()).toHaveAccessibleDescription("Not allowed.");
	});
});

describe("DisabledButtonHint when enabled", () => {
	it("calls onClick once for a click", async () => {
		const user = userEvent.setup();
		const onClick = vi.fn();
		renderButton({ onClick });

		await user.click(button());

		expect(onClick).toHaveBeenCalledTimes(1);
	});

	it("calls onClick once each for Enter and Space", async () => {
		const user = userEvent.setup();
		const onClick = vi.fn();
		renderButton({ onClick });
		await user.tab();

		await user.keyboard("{Enter}");
		expect(onClick).toHaveBeenCalledTimes(1);
		await user.keyboard(" ");
		expect(onClick).toHaveBeenCalledTimes(2);
	});

	it("carries no aria-disabled and ignores a reason", () => {
		const { container } = renderButton({ disabledReason: "Not now." });

		expect(button()).not.toHaveAttribute("aria-disabled");
		expect(button()).toHaveAccessibleDescription("");
		expect(screen.queryByText("Not now.")).not.toBeInTheDocument();
		expect(container.querySelectorAll("span")).toHaveLength(0);
	});

	it("submits its form when it is a submit button", async () => {
		const user = userEvent.setup();
		const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
		render(
			<form onSubmit={onSubmit}>
				<DisabledButtonHint type="submit">Delete</DisabledButtonHint>
			</form>
		);

		await user.click(button());

		expect(onSubmit).toHaveBeenCalledTimes(1);
	});
});

describe("DisabledButtonHint without an onClick handler", () => {
	it("can be clicked without raising an error", async () => {
		const user = userEvent.setup();
		const onError = vi.fn((event: ErrorEvent) => event.preventDefault());
		window.addEventListener("error", onError);
		renderButton();

		await user.click(button());
		window.removeEventListener("error", onError);

		expect(onError).not.toHaveBeenCalled();
	});
});

describe("DisabledButtonHint ref", () => {
	it("reaches the button element", () => {
		const ref = createRef<HTMLButtonElement>();
		render(<DisabledButtonHint ref={ref}>Delete</DisabledButtonHint>);

		expect(ref.current).toBe(button());
	});
});
