import { zodResolver } from "@hookform/resolvers/zod";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { useForm } from "react-hook-form";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
	Form,
	FormControl,
	FormDescription,
	FormField,
	FormItem,
	FormLabel,
	FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

const schema = z.object({
	name: z.string().min(3, "Name is too short"),
	notes: z.string().min(1, "Notes are required"),
});
type Values = z.infer<typeof schema>;

interface HarnessProps {
	hideLabel?: boolean;
	message?: ReactNode;
	onValid?: (values: Values) => void;
}

function Harness({ hideLabel, message, onValid = () => undefined }: HarnessProps) {
	const form = useForm<Values>({
		resolver: zodResolver(schema),
		defaultValues: { name: "", notes: "" },
	});
	return (
		<Form {...form}>
			<form onSubmit={form.handleSubmit(onValid)}>
				<FormField
					control={form.control}
					name="name"
					render={({ field }) => (
						<FormItem>
							<FormLabel className={hideLabel ? "sr-only" : undefined}>
								Name
							</FormLabel>
							<FormControl>
								<Input {...field} />
							</FormControl>
							<FormDescription>At least three letters</FormDescription>
							<FormMessage>{message}</FormMessage>
						</FormItem>
					)}
				/>
				<FormField
					control={form.control}
					name="notes"
					render={({ field }) => (
						<FormItem>
							<FormLabel>Notes</FormLabel>
							<FormControl>
								<Textarea {...field} />
							</FormControl>
							<FormMessage />
						</FormItem>
					)}
				/>
				<button type="submit">Save</button>
			</form>
		</Form>
	);
}

const submit = () => userEvent.click(screen.getByRole("button", { name: "Save" }));
const nameBox = () => screen.getByRole("textbox", { name: "Name" });

describe("Form", () => {
	it("names the control by its label and focuses it when the label is clicked", async () => {
		render(<Harness />);

		await userEvent.click(screen.getByText("Name"));

		expect(nameBox()).toHaveFocus();
	});

	it("keeps the name when the label is visually hidden", () => {
		render(<Harness hideLabel />);

		expect(nameBox()).toBeInTheDocument();
	});

	it("keeps two fields on one page apart: each label names only its own control", async () => {
		render(<Harness />);

		await userEvent.click(screen.getByText("Notes"));

		expect(screen.getByRole("textbox", { name: "Notes" })).toHaveFocus();
		expect(nameBox()).not.toHaveFocus();
		expect(nameBox().id).not.toBe(screen.getByRole("textbox", { name: "Notes" }).id);
	});

	it("starts valid, with no message", () => {
		render(<Harness />);

		expect(nameBox()).toHaveAttribute("aria-invalid", "false");
		expect(screen.queryByText("Name is too short")).not.toBeInTheDocument();
	});

	it("shows the schema message, marks the control invalid and describes it by the message", async () => {
		render(<Harness />);

		await submit();

		expect(await screen.findByText("Name is too short")).toBeInTheDocument();
		expect(nameBox()).toHaveAttribute("aria-invalid", "true");
		expect(nameBox()).toHaveAccessibleDescription(
			expect.stringContaining("Name is too short")
		);
	});

	it("includes the help text in the description with and without an error", async () => {
		render(<Harness />);
		expect(nameBox()).toHaveAccessibleDescription("At least three letters");

		await submit();

		await screen.findByText("Name is too short");
		expect(nameBox()).toHaveAccessibleDescription(
			expect.stringContaining("At least three letters")
		);
	});

	it("clears the message and the invalid state once the value is corrected", async () => {
		render(<Harness />);
		await submit();
		await screen.findByText("Name is too short");

		await userEvent.type(nameBox(), "Ada");

		expect(screen.queryByText("Name is too short")).not.toBeInTheDocument();
		expect(nameBox()).toHaveAttribute("aria-invalid", "false");
	});

	it("shows the message's children when there is no error", () => {
		render(<Harness message="Looks fine" />);

		expect(screen.getByText("Looks fine")).toBeInTheDocument();
	});

	it("replaces the children with the error text once there is an error", async () => {
		render(<Harness message="Looks fine" />);

		await submit();

		expect(await screen.findByText("Name is too short")).toBeInTheDocument();
		expect(screen.queryByText("Looks fine")).not.toBeInTheDocument();
	});

	it("does not announce the error as a live region", async () => {
		render(<Harness />);

		await submit();

		const message = await screen.findByText("Name is too short");
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(message).not.toHaveAttribute("aria-live");
		expect(message).not.toHaveAttribute("role");
	});

	it("moves focus to the first invalid control when submitted", async () => {
		render(<Harness />);

		await submit();

		await screen.findByText("Name is too short");
		expect(nameBox()).toHaveFocus();
	});

	it("moves focus to the first invalid textarea when only it is invalid", async () => {
		render(<Harness />);
		await userEvent.type(nameBox(), "Ada");

		await submit();

		await screen.findByText("Notes are required");
		expect(screen.getByRole("textbox", { name: "Notes" })).toHaveFocus();
	});

	it("submits the values typed into the controls", async () => {
		const onValid = vi.fn();
		render(<Harness onValid={onValid} />);

		await userEvent.type(nameBox(), "Ada");
		await userEvent.type(screen.getByRole("textbox", { name: "Notes" }), "hi");
		await submit();

		await vi.waitFor(() => expect(onValid).toHaveBeenCalledTimes(1));
		expect(onValid).toHaveBeenCalledWith(
			{ name: "Ada", notes: "hi" },
			expect.anything()
		);
	});
});
