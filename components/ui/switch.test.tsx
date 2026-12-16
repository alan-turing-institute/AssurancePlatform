import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

type Props = Partial<React.ComponentProps<typeof Switch>>;

function renderSwitch(props: Props = {}) {
	return render(
		<>
			<Switch id="notify" {...props} />
			<Label htmlFor="notify">Notifications</Label>
		</>
	);
}

const toggle = () => screen.getByRole("switch", { name: "Notifications" });

describe("Switch", () => {
	it.each([
		[true, "true"],
		[false, "false"],
	])("reports checked=%s as aria-checked=%s", (checked, expected) => {
		renderSwitch({ checked });

		expect(toggle()).toHaveAttribute("aria-checked", expected);
	});

	it("is named by aria-label when given one", () => {
		render(<Switch aria-label="Dark mode" />);

		expect(screen.getByRole("switch", { name: "Dark mode" })).toBeInTheDocument();
	});

	it("reports the new value on click and holds its state until the caller changes it", async () => {
		const user = userEvent.setup();
		const onCheckedChange = vi.fn();
		renderSwitch({ checked: false, onCheckedChange });

		await user.click(toggle());

		expect(onCheckedChange).toHaveBeenCalledExactlyOnceWith(true);
		expect(toggle()).toHaveAttribute("aria-checked", "false");
	});

	it.each(["{Enter}", " "])("toggles with %j", async (key) => {
		const user = userEvent.setup();
		const onCheckedChange = vi.fn();
		renderSwitch({ checked: false, onCheckedChange });

		await user.tab();
		await user.keyboard(key);

		expect(onCheckedChange).toHaveBeenCalledExactlyOnceWith(true);
	});

	it("toggles when its label is clicked", async () => {
		const user = userEvent.setup();
		const onCheckedChange = vi.fn();
		renderSwitch({ checked: true, onCheckedChange });

		await user.click(screen.getByText("Notifications"));

		expect(onCheckedChange).toHaveBeenCalledExactlyOnceWith(false);
	});

	it("toggles itself when uncontrolled", async () => {
		const user = userEvent.setup();
		renderSwitch();

		await user.click(toggle());

		expect(toggle()).toHaveAttribute("aria-checked", "true");
	});

	it("is disabled and ignores clicks and keys when disabled", async () => {
		const user = userEvent.setup();
		const onCheckedChange = vi.fn();
		renderSwitch({ disabled: true, onCheckedChange });

		await user.click(toggle());
		await user.keyboard(" ");

		expect(toggle()).toBeDisabled();
		expect(onCheckedChange).not.toHaveBeenCalled();
	});

	it("stays focusable and still reports clicks when only aria-disabled", async () => {
		const user = userEvent.setup();
		const onCheckedChange = vi.fn();
		renderSwitch({ "aria-disabled": true, onCheckedChange });

		await user.tab();
		expect(toggle()).toHaveFocus();
		await user.click(toggle());

		expect(toggle()).toHaveAttribute("aria-disabled", "true");
		expect(toggle()).toBeEnabled();
		expect(toggle()).toHaveFocus();
		expect(onCheckedChange).toHaveBeenCalledTimes(1);
	});

	it("passes a ref to the switch and calls onBlur when focus leaves", async () => {
		const user = userEvent.setup();
		const ref = createRef<HTMLButtonElement>();
		const onBlur = vi.fn();
		renderSwitch({ ref, onBlur });

		ref.current?.focus();
		expect(toggle()).toHaveFocus();
		await user.tab();

		expect(ref.current).toBe(toggle());
		expect(onBlur).toHaveBeenCalledTimes(1);
	});
});
