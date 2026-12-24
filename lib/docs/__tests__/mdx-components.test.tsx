import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { getMDXComponents } from "@/mdx-components";

describe("documentation pictures", () => {
	it("draws a picture at its own size, with no forced width", () => {
		const Picture = getMDXComponents().img as React.ElementType;

		render(
			<Picture
				alt="A wide photograph"
				height="768"
				src="/images/docs/photo.png"
				width="1365"
			/>
		);

		const image = screen.getByRole("img", { name: "A wide photograph" });
		expect(image).toHaveAttribute("width", "1365");
		expect(image).toHaveAttribute("height", "768");
		expect(image.style.width).toBe("");
	});
});
