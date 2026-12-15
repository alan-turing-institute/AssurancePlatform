import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";

type Props = Partial<React.ComponentProps<typeof Checkbox>>;

function renderCheckbox(props: Props = {}) {
	return render(
		<>
			<Checkbox aria-describedby="hint" id="terms" {...props} />
			<Label htmlFor="terms">Accept terms</Label>
			<p id="hint">You must accept to continue</p>
		</>
	);
}

const box = () => screen.getByRole("checkbox", { name: "Accept terms" });

describe("Checkbox", () => {
	it.each([
		[true, "true"],
		[false, "false"],
	])("reports checked=%s as aria-checked=%s", (checked, expected) => {
		renderCheckbox({ checked });

		expect(box()).toHaveAttribute("aria-checked", expected);
	});

	it("is named by the label that points at its id", () => {
		renderCheckbox({ checked: false });

		expect(box()).toBeInTheDocument();
	});

	it("is described by the element named in aria-describedby", () => {
		renderCheckbox({ checked: false });

		expect(box()).toHaveAccessibleDescription("You must accept to continue");
	});

	it("reports the new value on click and stays as it was until the caller changes it", async () => {
		const user = userEvent.setup();
		const onCheckedChange = vi.fn();
		renderCheckbox({ checked: false, onCheckedChange });

		await user.click(box());

		expect(onCheckedChange).toHaveBeenCalledWith(true);
		expect(box()).toHaveAttribute("aria-checked", "false");
	});

	it("reports false when a ticked box is clicked", async () => {
		const user = userEvent.setup();
		const onCheckedChange = vi.fn();
		renderCheckbox({ checked: true, onCheckedChange });

		await user.click(box());

		expect(onCheckedChange).toHaveBeenCalledWith(false);
	});

	it("toggles when its label is clicked", async () => {
		const user = userEvent.setup();
		const onCheckedChange = vi.fn();
		renderCheckbox({ checked: false, onCheckedChange });

		await user.click(screen.getByText("Accept terms"));

		expect(onCheckedChange).toHaveBeenCalledWith(true);
	});

	it("toggles with Space but not with Enter", async () => {
		const user = userEvent.setup();
		const onCheckedChange = vi.fn();
		renderCheckbox({ checked: false, onCheckedChange });

		await user.tab();
		await user.keyboard("{Enter}");
		expect(onCheckedChange).not.toHaveBeenCalled();
		await user.keyboard(" ");
		expect(onCheckedChange).toHaveBeenCalledExactlyOnceWith(true);
	});

	it("is disabled and ignores clicks, Space and label clicks when disabled", async () => {
		const user = userEvent.setup();
		const onCheckedChange = vi.fn();
		renderCheckbox({ checked: false, disabled: true, onCheckedChange });

		await user.click(box());
		await user.click(screen.getByText("Accept terms"));
		box().focus();
		await user.keyboard(" ");

		expect(box()).toBeDisabled();
		expect(onCheckedChange).not.toHaveBeenCalled();
	});

	it("toggles itself when uncontrolled", async () => {
		const user = userEvent.setup();
		renderCheckbox();

		await user.click(box());

		expect(box()).toHaveAttribute("aria-checked", "true");
	});
});
