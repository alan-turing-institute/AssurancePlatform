import { describe, expect, it } from "vitest";
import { pictureDisplaySize } from "../picture-size";

describe("pictureDisplaySize", () => {
	it("shows a screenshot at half its file size", () => {
		expect(
			pictureDisplaySize("/images/docs/shots/m2-03.png", "1012", "1600")
		).toEqual({ width: 506, height: 800 });
	});

	it("shows any other picture at its file size", () => {
		expect(pictureDisplaySize("/images/docs/photo.png", 1365, 768)).toEqual({
			width: 1365,
			height: 768,
		});
	});

	it("falls back to 800 by 400 when a size is missing or not a number", () => {
		const fallback = { width: 800, height: 400 };

		expect(
			pictureDisplaySize("/images/docs/shots/m2-03.png", undefined, "1600")
		).toEqual(fallback);
		expect(pictureDisplaySize("/images/docs/photo.png", "100%", "768")).toEqual(
			fallback
		);
	});
});
