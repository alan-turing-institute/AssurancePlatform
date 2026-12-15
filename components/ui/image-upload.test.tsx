import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImageUpload } from "@/components/ui/image-upload";

const MB = 1024 * 1024;

function imageFile(name = "photo.png", size = 1024, type = "image/png") {
	const file = new File(["x"], name, { type });
	Object.defineProperty(file, "size", { value: size });
	return file;
}

function dropArea() {
	return screen.getByRole("presentation");
}

function fileInput(container: HTMLElement) {
	// The chooser's input has no label of its own, so it is found by type.
	const input = container.querySelector<HTMLInputElement>("input[type=file]");
	if (!input) {
		throw new Error("no file input");
	}
	return input;
}

function transfer(files: File[]) {
	return { dataTransfer: { files, types: ["Files"] } };
}

async function dropFiles(files: File[]) {
	await act(async () => {
		fireEvent.drop(dropArea(), transfer(files));
		await Promise.resolve();
	});
}

beforeEach(() => {
	URL.createObjectURL = vi.fn(() => "blob:chosen-preview");
	URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("ImageUpload with no image", () => {
	it("explains how to add one, with the size limit from maxSize", () => {
		render(<ImageUpload maxSize={3 * MB} onChange={vi.fn()} />);

		expect(screen.getByText("Upload an image")).toBeInTheDocument();
		expect(
			screen.getByText("Drag and drop an image file, or click to select")
		).toBeInTheDocument();
		expect(
			screen.getByText("PNG, JPG, JPEG, GIF, WEBP up to 3MB")
		).toBeInTheDocument();
	});

	it("defaults the size limit to 5MB", () => {
		render(<ImageUpload onChange={vi.fn()} />);

		expect(
			screen.getByText("PNG, JPG, JPEG, GIF, WEBP up to 5MB")
		).toBeInTheDocument();
	});

	it("is reached by Tab and opens the file chooser on Enter and on Space", async () => {
		const user = userEvent.setup();
		const open = vi
			.spyOn(HTMLInputElement.prototype, "click")
			.mockImplementation(() => undefined);
		render(<ImageUpload onChange={vi.fn()} />);

		await user.tab();
		expect(dropArea()).toHaveFocus();
		await user.keyboard("{Enter}");
		await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
		await user.keyboard(" ");

		await waitFor(() => expect(open).toHaveBeenCalledTimes(2));
	});

	it("opens the file chooser when clicked", async () => {
		const user = userEvent.setup();
		const open = vi
			.spyOn(HTMLInputElement.prototype, "click")
			.mockImplementation(() => undefined);
		render(<ImageUpload onChange={vi.fn()} />);

		await user.click(dropArea());

		await waitFor(() => expect(open).toHaveBeenCalled());
	});

	it("changes its heading while files are dragged over it", () => {
		render(<ImageUpload onChange={vi.fn()} />);

		fireEvent.dragEnter(dropArea(), transfer([imageFile()]));

		return waitFor(() =>
			expect(screen.getByText("Drop your image here")).toBeInTheDocument()
		);
	});

	it("passes one chosen image to onChange once and shows a preview", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		const { container } = render(<ImageUpload onChange={onChange} />);
		const file = imageFile();

		await user.upload(fileInput(container), file);

		expect(onChange).toHaveBeenCalledExactlyOnceWith(file);
		expect(screen.getByAltText("Upload preview")).toHaveAttribute(
			"src",
			"blob:chosen-preview"
		);
	});

	it("accepts a dropped image the same way", async () => {
		const onChange = vi.fn();
		render(<ImageUpload onChange={onChange} />);
		const file = imageFile("dropped.jpg", 2048, "image/jpeg");

		await dropFiles([file]);

		await waitFor(() => expect(onChange).toHaveBeenCalledExactlyOnceWith(file));
		expect(screen.getByAltText("Upload preview")).toBeInTheDocument();
	});

	it("refuses a file over the size limit and says so", async () => {
		const onChange = vi.fn();
		render(<ImageUpload onChange={onChange} />);

		await dropFiles([imageFile("big.png", 6 * MB)]);

		expect(
			await screen.findByText("File is too large. Maximum size is 5MB")
		).toBeInTheDocument();
		expect(onChange).not.toHaveBeenCalled();
	});

	it("names a smaller limit when maxSize is smaller", async () => {
		render(<ImageUpload maxSize={2 * MB} onChange={vi.fn()} />);

		await dropFiles([imageFile("big.png", 3 * MB)]);

		expect(
			await screen.findByText("File is too large. Maximum size is 2MB")
		).toBeInTheDocument();
	});

	it("refuses a file of another type and says so", async () => {
		const onChange = vi.fn();
		render(<ImageUpload onChange={onChange} />);

		await dropFiles([imageFile("notes.txt", 10, "text/plain")]);

		expect(
			await screen.findByText("Invalid file type. Please upload an image file.")
		).toBeInTheDocument();
		expect(onChange).not.toHaveBeenCalled();
	});

	it("refuses several files dropped at once and says the upload failed", async () => {
		const onChange = vi.fn();
		render(<ImageUpload onChange={onChange} />);

		await dropFiles([imageFile("a.png"), imageFile("b.png")]);

		expect(
			await screen.findByText("File upload failed. Please try again.")
		).toBeInTheDocument();
		expect(onChange).not.toHaveBeenCalled();
	});

	it("clears an earlier error when a later file is accepted", async () => {
		const user = userEvent.setup();
		const { container } = render(<ImageUpload onChange={vi.fn()} />);
		await dropFiles([imageFile("notes.txt", 10, "text/plain")]);
		await screen.findByText("Invalid file type. Please upload an image file.");

		await user.upload(fileInput(container), imageFile());

		expect(
			screen.queryByText("Invalid file type. Please upload an image file.")
		).not.toBeInTheDocument();
	});
});

describe("ImageUpload extras", () => {
	it("starts with no error message", () => {
		const { container } = render(<ImageUpload onChange={vi.fn()} />);

		expect(container.textContent).toBe(
			"Upload an imageDrag and drop an image file, or click to selectPNG, JPG, JPEG, GIF, WEBP up to 5MB"
		);
	});

	it.each([
		"photo.png",
		"photo.jpg",
		"photo.jpeg",
		"photo.gif",
		"photo.webp",
	])("accepts %s by its extension even when the type is not an image", async (name) => {
		const onChange = vi.fn();
		render(<ImageUpload onChange={onChange} />);
		const file = imageFile(name, 1024, "application/octet-stream");

		await dropFiles([file]);

		await waitFor(() => expect(onChange).toHaveBeenCalledExactlyOnceWith(file));
	});

	it("refuses a file whose extension is not listed and whose type is not an image", async () => {
		const onChange = vi.fn();
		render(<ImageUpload onChange={onChange} />);

		await dropFiles([imageFile("photo.bmp", 1024, "application/octet-stream")]);

		expect(
			await screen.findByText("Invalid file type. Please upload an image file.")
		).toBeInTheDocument();
		expect(onChange).not.toHaveBeenCalled();
	});

	it("leaves no error box once a later file is accepted", async () => {
		const user = userEvent.setup();
		const { container } = render(<ImageUpload onChange={vi.fn()} />);
		await dropFiles([imageFile("notes.txt", 10, "text/plain")]);
		await screen.findByText("Invalid file type. Please upload an image file.");

		await user.upload(fileInput(container), imageFile());

		expect(container.textContent).toBe("Remove Image");
	});

	it("clears an error message when the image is removed", async () => {
		const user = userEvent.setup();
		const { container, rerender } = render(<ImageUpload onChange={vi.fn()} />);
		await dropFiles([imageFile("notes.txt", 10, "text/plain")]);
		await screen.findByText("Invalid file type. Please upload an image file.");
		rerender(
			<ImageUpload onChange={vi.fn()} value="https://example.test/a.png" />
		);
		expect(
			screen.getByText("Invalid file type. Please upload an image file.")
		).toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: "Remove Image" }));

		expect(container.textContent).toBe("Remove Image");
	});

	it("hands a dropped file to the latest onChange", async () => {
		const first = vi.fn();
		const second = vi.fn();
		const { rerender } = render(<ImageUpload onChange={first} />);
		rerender(<ImageUpload onChange={second} />);
		const file = imageFile();

		await dropFiles([file]);

		await waitFor(() => expect(second).toHaveBeenCalledExactlyOnceWith(file));
		expect(first).not.toHaveBeenCalled();
	});

	it("names the latest size limit in the too-large message", async () => {
		const { rerender } = render(<ImageUpload maxSize={5 * MB} onChange={vi.fn()} />);
		rerender(<ImageUpload maxSize={2 * MB} onChange={vi.fn()} />);

		await dropFiles([imageFile("big.png", 3 * MB)]);

		expect(
			await screen.findByText("File is too large. Maximum size is 2MB")
		).toBeInTheDocument();
	});

	it("releases no preview address when the shown image came from value", async () => {
		const user = userEvent.setup();
		render(<ImageUpload onChange={vi.fn()} value="https://example.test/a.png" />);

		await user.click(screen.getByRole("button", { name: "Remove Image" }));

		expect(URL.revokeObjectURL).not.toHaveBeenCalled();
	});

	it("shows the drop area, not a preview, when value is a file", () => {
		render(<ImageUpload onChange={vi.fn()} value={imageFile()} />);

		expect(screen.getByText("Upload an image")).toBeInTheDocument();
		expect(screen.queryByAltText("Upload preview")).not.toBeInTheDocument();
	});
});

describe("ImageUpload with an image", () => {
	it("shows the stored image from value", () => {
		render(<ImageUpload onChange={vi.fn()} value="https://example.test/a.png" />);

		expect(screen.getByAltText("Upload preview")).toHaveAttribute(
			"src",
			"https://example.test/a.png"
		);
		expect(screen.queryByText("Upload an image")).not.toBeInTheDocument();
	});

	it("prefers a newly chosen file over value", async () => {
		const user = userEvent.setup();
		const { container, rerender } = render(<ImageUpload onChange={vi.fn()} />);
		await user.upload(fileInput(container), imageFile());

		rerender(
			<ImageUpload onChange={vi.fn()} value="https://example.test/a.png" />
		);

		expect(screen.getByAltText("Upload preview")).toHaveAttribute(
			"src",
			"blob:chosen-preview"
		);
	});

	it("removes the preview, calls onRemove and then onChange with an empty string", async () => {
		const user = userEvent.setup();
		const calls: string[] = [];
		const onRemove = vi.fn(() => calls.push("remove"));
		const onChange = vi.fn((v: unknown) =>
			calls.push(v === "" ? "change-empty" : "change-file")
		);
		const { container } = render(
			<ImageUpload onChange={onChange} onRemove={onRemove} />
		);
		await user.upload(fileInput(container), imageFile());

		await user.click(screen.getByRole("button", { name: "Remove Image" }));

		expect(calls).toEqual(["change-file", "remove", "change-empty"]);
		expect(screen.queryByAltText("Upload preview")).not.toBeInTheDocument();
		expect(screen.getByText("Upload an image")).toBeInTheDocument();
		expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:chosen-preview");
	});

	it("removes without an onRemove handler", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		render(<ImageUpload onChange={onChange} value="https://example.test/a.png" />);

		await user.click(screen.getByRole("button", { name: "Remove Image" }));

		expect(onChange).toHaveBeenCalledExactlyOnceWith("");
	});

	it("can be removed from the keyboard", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		render(<ImageUpload onChange={onChange} value="https://example.test/a.png" />);

		await user.tab();
		expect(screen.getByRole("button", { name: "Remove Image" })).toHaveFocus();
		await user.keyboard("{Enter}");

		expect(onChange).toHaveBeenCalledExactlyOnceWith("");
	});
});

describe("ImageUpload when disabled", () => {
	it("is not reached by Tab and ignores clicks", async () => {
		const user = userEvent.setup();
		const open = vi
			.spyOn(HTMLInputElement.prototype, "click")
			.mockImplementation(() => undefined);
		render(<ImageUpload disabled onChange={vi.fn()} />);

		await user.tab();
		expect(dropArea()).not.toHaveFocus();
		await user.click(dropArea());

		expect(open).not.toHaveBeenCalled();
	});

	it("ignores a drop", async () => {
		const onChange = vi.fn();
		render(<ImageUpload disabled onChange={onChange} />);

		await dropFiles([imageFile()]);

		expect(onChange).not.toHaveBeenCalled();
		expect(screen.queryByAltText("Upload preview")).not.toBeInTheDocument();
	});

	it("disables the Remove Image button", () => {
		render(
			<ImageUpload
				disabled
				onChange={vi.fn()}
				value="https://example.test/a.png"
			/>
		);

		expect(screen.getByRole("button", { name: "Remove Image" })).toBeDisabled();
	});
});
