import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PresetSwatch, resolveColour } from "@/components/ui/preset-swatch";

describe("PresetSwatch", () => {
	it("adds no text, role or name to the preset button around it", () => {
		render(
			<button type="button">
				<PresetSwatch background="0 0% 100%" primary="0 0% 0%" sidebar="0 0% 90%" />
				Ocean
			</button>
		);

		const button = screen.getByRole("button", { name: "Ocean" });
		expect(button).toHaveTextContent(/^Ocean$/);
		expect(button.querySelector("[role]")).toBeNull();
		expect(screen.queryByRole("img")).not.toBeInTheDocument();
	});
});

describe("resolveColour", () => {
	it("returns an oklch colour unchanged", () => {
		expect(resolveColour("oklch(0.5 0.1 200)")).toBe("oklch(0.5 0.1 200)");
	});

	it("wraps a bare HSL value as an hsl colour", () => {
		expect(resolveColour("210 40% 98%")).toBe("hsl(210 40% 98%)");
	});

	it("wraps a value that merely contains oklch( later on", () => {
		expect(resolveColour("x oklch(1 1 1)")).toBe("hsl(x oklch(1 1 1))");
	});
});
