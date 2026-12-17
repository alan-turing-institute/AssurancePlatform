import { render, screen, within } from "@testing-library/react";
import { AlertCircle } from "lucide-react";
import { describe, expect, it } from "vitest";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

describe("Alert", () => {
	it.each([
		["default", undefined],
		["destructive", "destructive" as const],
	])("announces a %s alert with its message", (_name, variant) => {
		render(
			<Alert variant={variant}>
				<AlertDescription>Something needs attention</AlertDescription>
			</Alert>
		);

		expect(screen.getByRole("alert")).toHaveTextContent(
			"Something needs attention"
		);
	});

	it("adds no text to the alert when it holds an icon", () => {
		render(
			<Alert>
				<AlertCircle />

				<AlertDescription>Check your details</AlertDescription>
			</Alert>
		);

		expect(screen.getByRole("alert")).toHaveAccessibleName("");
		expect(screen.getByRole("alert").textContent).toBe("Check your details");
	});

	it("shows the title as a level 5 heading inside the alert", () => {
		render(
			<Alert>
				<AlertTitle>Heads up</AlertTitle>
				<AlertDescription>Check your details</AlertDescription>
			</Alert>
		);

		expect(
			within(screen.getByRole("alert")).getByRole("heading", {
				level: 5,
				name: "Heads up",
			})
		).toBeInTheDocument();
	});

	it("passes attributes through to the alert element", () => {
		render(
			<Alert aria-live="assertive" id="form-error">
				<AlertDescription>Bad password</AlertDescription>
			</Alert>
		);

		const alert = screen.getByRole("alert");
		expect(alert).toHaveAttribute("id", "form-error");
		expect(alert).toHaveAttribute("aria-live", "assertive");
	});

	it("shows several alerts at once, each as its own alert", () => {
		render(
			<>
				<Alert variant="destructive">
					<AlertDescription>First problem</AlertDescription>
				</Alert>
				<Alert variant="destructive">
					<AlertDescription>Second problem</AlertDescription>
				</Alert>
			</>
		);

		const alerts = screen.getAllByRole("alert");
		expect(alerts).toHaveLength(2);
		expect(alerts[0]).toHaveTextContent("First problem");
		expect(alerts[1]).toHaveTextContent("Second problem");
	});
});
