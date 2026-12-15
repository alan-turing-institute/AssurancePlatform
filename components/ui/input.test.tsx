import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Input } from "@/components/ui/input";

function Controlled({ onChange }: { onChange: (value: string) => void }) {
	const [value, setValue] = useState("");
	return (
		<Input
			aria-label="Name"
			onChange={(e) => {
				setValue(e.target.value);
				onChange(e.target.value);
			}}
			value={value}
		/>
	);
}

describe("Input", () => {
	it("accepts typing and reports each change", async () => {
		const onChange = vi.fn();
		render(<Controlled onChange={onChange} />);

		await userEvent.type(screen.getByRole("textbox", { name: "Name" }), "abc");

		expect(onChange.mock.calls.map((c) => c[0])).toEqual(["a", "ab", "abc"]);
		expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("abc");
	});

	it("is not a textbox when type is password, and is found by its label", () => {
		render(
			<>
				<label htmlFor="pw">Password</label>
				<Input id="pw" type="password" />
			</>
		);

		expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
		expect(screen.getByLabelText("Password")).toHaveAttribute(
			"type",
			"password"
		);
	});

	it("takes the role matching its type", () => {
		render(<Input aria-label="Amount" type="number" />);

		expect(screen.getByRole("spinbutton", { name: "Amount" })).toBeInTheDocument();
	});

	it("is skipped by Tab and cannot be typed in when disabled", async () => {
		const user = userEvent.setup();
		render(
			<>
				<Input aria-label="Locked" defaultValue="x" disabled />
				<button type="button">Next</button>
			</>
		);

		await user.tab();
		await user.type(screen.getByLabelText("Locked"), "yz");

		expect(screen.getByRole("button", { name: "Next" })).toHaveFocus();
		expect(screen.getByLabelText("Locked")).toHaveValue("x");
	});

	it("can be focused but not changed when read-only", async () => {
		const user = userEvent.setup();
		render(<Input aria-label="Fixed" defaultValue="x" readOnly />);

		await user.tab();
		await user.keyboard("yz");

		expect(screen.getByLabelText("Fixed")).toHaveFocus();
		expect(screen.getByLabelText("Fixed")).toHaveValue("x");
	});

	it("stops typing at maxLength", async () => {
		render(<Input aria-label="Code" maxLength={3} />);

		await userEvent.type(screen.getByLabelText("Code"), "abcdef");

		expect(screen.getByLabelText("Code")).toHaveValue("abc");
	});

	it("passes native attributes through to the element", () => {
		render(
			<Input
				aria-describedby="hint"
				aria-label="Email"
				autoComplete="email"
				id="email"
				inputMode="email"
				placeholder="you@example.org"
			/>
		);

		const input = screen.getByRole("textbox", { name: "Email" });
		expect(input).toHaveAttribute("placeholder", "you@example.org");
		expect(input).toHaveAttribute("autocomplete", "email");
		expect(input).toHaveAttribute("inputmode", "email");
		expect(input).toHaveAttribute("aria-describedby", "hint");
		expect(input).toHaveAttribute("id", "email");
	});

	it("passes min and accept through to the element", () => {
		render(
			<>
				<Input aria-label="Count" min={2} type="number" />
				<Input aria-label="Upload" accept=".png" type="file" />
			</>
		);

		expect(screen.getByLabelText("Count")).toHaveAttribute("min", "2");
		expect(screen.getByLabelText("Upload")).toHaveAttribute("accept", ".png");
	});

	it("lets a caller focus it through a ref", () => {
		const ref = createRef<HTMLInputElement>();
		render(<Input aria-label="Focus me" ref={ref} />);

		ref.current?.focus();

		expect(screen.getByLabelText("Focus me")).toHaveFocus();
	});
});
