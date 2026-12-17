import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";

type GroupProps = Partial<React.ComponentProps<typeof RadioGroup>>;

function renderGroup(
	props: GroupProps = {},
	disabledItem?: "a" | "b" | "c"
) {
	return render(
		<>
			<button type="button">Before</button>
			<span id="group-label">Pick a size</span>
			<RadioGroup aria-labelledby="group-label" {...props}>
				{(["a", "b", "c"] as const).map((v) => (
					<div key={v}>
						<RadioGroupItem
							aria-describedby="note"
							disabled={disabledItem === v}
							id={`r-${v}`}
							value={v}
						/>
						<Label htmlFor={`r-${v}`}>Option {v.toUpperCase()}</Label>
					</div>
				))}
			</RadioGroup>
			<p id="note">Choose carefully</p>
			<button type="button">After</button>
		</>
	);
}

// The group moves focus and selects a moment after the key goes down, so the
// key is held until the new item is selected.
async function arrowTo(
	user: ReturnType<typeof userEvent.setup>,
	key: string,
	letter: string
) {
	await user.keyboard(`{${key}>}`);
	await waitFor(() => expect(radio(letter)).toHaveAttribute("aria-checked", "true"));
	await user.keyboard(`{/${key}}`);
	expect(radio(letter)).toHaveFocus();
}

const radio = (letter: string) =>
	screen.getByRole("radio", { name: `Option ${letter}` });

describe("RadioGroup", () => {
	it("is a radiogroup named through aria-labelledby", () => {
		renderGroup();

		expect(
			screen.getByRole("radiogroup", { name: "Pick a size" })
		).toBeInTheDocument();
	});

	it("shows items as radios named by their labels, checked to match the value", () => {
		renderGroup({ value: "b" });

		expect(radio("A")).toHaveAttribute("aria-checked", "false");
		expect(radio("B")).toHaveAttribute("aria-checked", "true");
		expect(radio("C")).toHaveAttribute("aria-checked", "false");
	});

	it("describes items by the aria-describedby element", () => {
		renderGroup();

		expect(radio("A")).toHaveAccessibleDescription("Choose carefully");
	});

	it("selects an item on click and reports its value", async () => {
		const user = userEvent.setup();
		const onValueChange = vi.fn();
		renderGroup({ onValueChange });

		await user.click(radio("C"));

		expect(onValueChange).toHaveBeenCalledExactlyOnceWith("c");
		expect(radio("C")).toHaveAttribute("aria-checked", "true");
	});

	it("selects the matching item when its label is clicked", async () => {
		const user = userEvent.setup();
		const onValueChange = vi.fn();
		renderGroup({ onValueChange });

		await user.click(screen.getByText("Option B"));

		expect(onValueChange).toHaveBeenCalledExactlyOnceWith("b");
	});

	it("does not change a controlled selection until the caller does", async () => {
		const user = userEvent.setup();
		renderGroup({ value: "a", onValueChange: vi.fn() });

		await user.click(radio("B"));

		expect(radio("A")).toHaveAttribute("aria-checked", "true");
		expect(radio("B")).toHaveAttribute("aria-checked", "false");
	});

	it("takes Tab to the checked item and one more Tab out of the group", async () => {
		const user = userEvent.setup();
		renderGroup({ value: "b" });

		await user.tab();
		await user.tab();
		expect(radio("B")).toHaveFocus();
		await user.tab();
		expect(screen.getByRole("button", { name: "After" })).toHaveFocus();
	});

	it("takes Tab to the first item when none is checked", async () => {
		const user = userEvent.setup();
		renderGroup();

		await user.tab();
		await user.tab();

		expect(radio("A")).toHaveFocus();
	});

	it("moves and selects with arrow keys, wrapping at the ends", async () => {
		const user = userEvent.setup();
		renderGroup({ defaultValue: "a" });

		radio("A").focus();
		await arrowTo(user, "ArrowDown", "B");
		await arrowTo(user, "ArrowUp", "A");
		await arrowTo(user, "ArrowLeft", "C");
		await arrowTo(user, "ArrowRight", "A");
		await arrowTo(user, "ArrowRight", "B");
	});

	it("selects the focused item with Space", async () => {
		const user = userEvent.setup();
		const onValueChange = vi.fn();
		renderGroup({ onValueChange });

		radio("B").focus();
		await user.keyboard(" ");

		expect(onValueChange).toHaveBeenCalledExactlyOnceWith("b");
	});

	it("cannot select anything when the whole group is disabled", async () => {
		const user = userEvent.setup();
		const onValueChange = vi.fn();
		renderGroup({ disabled: true, onValueChange });

		await user.click(radio("A"));

		expect(radio("A")).toBeDisabled();
		expect(onValueChange).not.toHaveBeenCalled();
	});

	it("cannot select a disabled item and arrow keys skip it", async () => {
		const user = userEvent.setup();
		const onValueChange = vi.fn();
		renderGroup({ defaultValue: "a", onValueChange }, "b");

		await user.click(radio("B"));
		expect(onValueChange).not.toHaveBeenCalled();

		radio("A").focus();
		await arrowTo(user, "ArrowDown", "C");
	});

	it("passes key presses made on items to the group's onKeyDown", async () => {
		const user = userEvent.setup();
		const onKeyDown = vi.fn();
		renderGroup({ onKeyDown });

		radio("A").focus();
		await user.keyboard("x");

		expect(onKeyDown).toHaveBeenCalledTimes(1);
		expect(onKeyDown.mock.calls[0]?.[0].key).toBe("x");
	});
});
