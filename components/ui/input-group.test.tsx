import { zodResolver } from "@hookform/resolvers/zod";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useForm } from "react-hook-form";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
	Form,
	FormControl,
	FormField,
	FormItem,
	FormLabel,
	FormMessage,
} from "@/components/ui/form";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
	InputGroupText,
	InputGroupTextarea,
} from "@/components/ui/input-group";

const schema = z.object({ password: z.string().min(8, "Password is too short") });

function PasswordForm({
	onReveal = () => undefined,
	onSubmit = () => undefined,
	focusOnMount = false,
}: {
	onReveal?: () => void;
	onSubmit?: () => void;
	focusOnMount?: boolean;
}) {
	const form = useForm({
		resolver: zodResolver(schema),
		defaultValues: { password: "" },
	});
	return (
		<Form {...form}>
			<form onSubmit={form.handleSubmit(onSubmit)}>
				<FormField
					control={form.control}
					name="password"
					render={({ field }) => (
						<FormItem>
							<FormLabel>Password</FormLabel>
							<InputGroup>
								<FormControl>
									<InputGroupInput type="password" {...field} />
								</FormControl>
								<InputGroupAddon align="inline-end">
									<InputGroupButton aria-label="Show password" onClick={onReveal}>
										eye
									</InputGroupButton>
								</InputGroupAddon>
							</InputGroup>
							<FormMessage />
						</FormItem>
					)}
				/>
				<button onClick={() => focusOnMount && form.setFocus("password")} type="button">
					Refocus
				</button>
				<button type="submit">Sign in</button>
			</form>
		</Form>
	);
}

const passwordBox = () => screen.getByLabelText("Password");

describe("InputGroup", () => {
	it("lets the label name the password box inside FormControl", async () => {
		render(<PasswordForm />);

		await userEvent.click(screen.getByText("Password"));

		expect(passwordBox()).toHaveFocus();
	});

	it("describes the password box with the validation error", async () => {
		render(<PasswordForm />);

		await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

		await screen.findByText("Password is too short");
		expect(passwordBox()).toHaveAttribute("aria-invalid", "true");
		expect(passwordBox()).toHaveAccessibleDescription("Password is too short");
	});

	it("does not submit the form when the add-on button is activated", async () => {
		const onSubmit = vi.fn();
		const onReveal = vi.fn();
		render(<PasswordForm onReveal={onReveal} onSubmit={onSubmit} />);
		await userEvent.type(passwordBox(), "long-enough-password");

		await userEvent.click(screen.getByRole("button", { name: "Show password" }));

		expect(onReveal).toHaveBeenCalledTimes(1);
		expect(screen.queryByText("Password is too short")).not.toBeInTheDocument();
		expect(onSubmit).not.toHaveBeenCalled();
	});

	it("reaches the button by Tab after the box and activates it from the keyboard", async () => {
		const user = userEvent.setup();
		const onReveal = vi.fn();
		render(<PasswordForm onReveal={onReveal} />);

		await user.tab();
		expect(passwordBox()).toHaveFocus();
		await user.tab();
		expect(screen.getByRole("button", { name: "Show password" })).toHaveFocus();
		await user.keyboard("{Enter}");
		await user.keyboard(" ");

		expect(onReveal).toHaveBeenCalledTimes(2);
	});

	it("moves focus to the text box when an empty part of the add-on is clicked", async () => {
		render(
			<InputGroup>
				<InputGroupInput aria-label="Search" />
				<InputGroupAddon data-testid="addon">
					<span>@</span>
				</InputGroupAddon>
			</InputGroup>
		);

		await userEvent.click(screen.getByTestId("addon"));

		expect(screen.getByRole("textbox", { name: "Search" })).toHaveFocus();
	});

	it("keeps focus on the button when the button inside an add-on is clicked", async () => {
		render(<PasswordForm />);

		await userEvent.click(screen.getByRole("button", { name: "Show password" }));

		expect(screen.getByRole("button", { name: "Show password" })).toHaveFocus();
		expect(passwordBox()).not.toHaveFocus();
	});

	it("lets a ref-based focus call reach the password box", async () => {
		render(<PasswordForm focusOnMount />);

		await userEvent.click(screen.getByRole("button", { name: "Refocus" }));

		expect(passwordBox()).toHaveFocus();
	});

	it("shows text add-ons and a multi-line control that takes typing", async () => {
		const user = userEvent.setup();
		render(
			<InputGroup>
				<InputGroupAddon>
					<InputGroupText>Notes:</InputGroupText>
				</InputGroupAddon>
				<InputGroupTextarea aria-label="Notes" />
			</InputGroup>
		);

		expect(screen.getByText("Notes:")).toBeVisible();
		await user.type(screen.getByRole("textbox", { name: "Notes" }), "a{Enter}b");
		expect(screen.getByRole("textbox", { name: "Notes" })).toHaveValue("a\nb");
	});

	it("does nothing when an add-on is clicked and the group has no text box", async () => {
		const errors: Event[] = [];
		const onError = (event: Event) => {
			event.preventDefault();
			errors.push(event);
		};
		window.addEventListener("error", onError);
		try {
			render(
				<InputGroup>
					<InputGroupAddon>
						<InputGroupText>Prefix</InputGroupText>
					</InputGroupAddon>
				</InputGroup>
			);

			await userEvent.click(screen.getByText("Prefix"));

			expect(errors).toHaveLength(0);
		} finally {
			window.removeEventListener("error", onError);
		}
	});

	it("exposes the group and its add-on as unnamed groups", () => {
		render(
			<InputGroup>
				<InputGroupInput aria-label="Search" />
				<InputGroupAddon>
					<span>@</span>
				</InputGroupAddon>
			</InputGroup>
		);

		const groups = screen.getAllByRole("group");
		expect(groups).toHaveLength(2);
		for (const group of groups) {
			expect(group).not.toHaveAccessibleName();
		}
	});
});
