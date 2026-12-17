import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";

describe("Avatar", () => {
	it("shows the initials straight away", () => {
		render(
			<Avatar>
				<AvatarFallback>AB</AvatarFallback>
			</Avatar>
		);

		expect(screen.getByText("AB")).toBeVisible();
	});

	it("shows the picture, named by its alt text, once it has loaded", async () => {
		const RealImage = window.Image;
		class LoadingImage {
			complete = false;
			naturalWidth = 0;
			private readonly loaders = new Set<(event: unknown) => void>();
			addEventListener(type: string, listener: (event: unknown) => void) {
				if (type === "load") {
					this.loaders.add(listener);
				}
			}
			removeEventListener(_type: string, listener: (event: unknown) => void) {
				this.loaders.delete(listener);
			}
			set src(_value: string) {
				queueMicrotask(() => {
					this.complete = true;
					this.naturalWidth = 32;
					for (const loaded of this.loaders) {
						loaded({ currentTarget: this });
					}
				});
			}
		}
		vi.stubGlobal("Image", LoadingImage);
		window.Image = LoadingImage as unknown as typeof Image;
		try {
			render(
				<Avatar>
					<AvatarImage alt="Ada Byron" src="https://example.test/ada.png" />
					<AvatarFallback>AB</AvatarFallback>
				</Avatar>
			);

			expect(await screen.findByRole("img", { name: "Ada Byron" })).toBeVisible();
			expect(screen.queryByText("AB")).not.toBeInTheDocument();
		} finally {
			window.Image = RealImage;
			vi.unstubAllGlobals();
		}
	});

	it("renders no picture when no image is given", () => {
		const { container } = render(
			<Avatar>
				<AvatarFallback>AB</AvatarFallback>
			</Avatar>
		);

		expect(screen.queryByRole("img")).not.toBeInTheDocument();
		expect(container.querySelector("img")).toBeNull();
	});

	it("reads as plain text next to the user's name, with no role or name of its own", () => {
		render(
			<div>
				<Avatar data-testid="avatar">
					<AvatarFallback>AB</AvatarFallback>
				</Avatar>
				<span>Ada Byron</span>
			</div>
		);

		const avatar = screen.getByTestId("avatar");
		expect(avatar).not.toHaveAttribute("role");
		expect(avatar).not.toHaveAccessibleName();
		expect(screen.queryByRole("img")).not.toBeInTheDocument();
		expect(screen.getByText("Ada Byron")).toBeInTheDocument();
	});
});
