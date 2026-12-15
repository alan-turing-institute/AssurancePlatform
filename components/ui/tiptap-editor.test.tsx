import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import TiptapEditor from "@/components/ui/tiptap-editor";

const BUTTON_NAMES = [
	"Bold",
	"Italic",
	"Strikethrough",
	"Align Left",
	"Align Center",
	"Align Right",
	"Bullet List",
	"Ordered List",
	"Quote",
	"H1",
	"H2",
	"H3",
];

const editorArea = () => screen.findByRole("textbox");
// The editor keeps an empty paragraph after a block at the end; it is not content.
const lastHtml = (onChange: ReturnType<typeof vi.fn>) =>
	String(onChange.mock.calls.at(-1)?.[0]).replace(/<p><\/p>$/, "");

beforeEach(() => {
	// jsdom has no layout, and the editor asks the document where a click landed.
	document.elementFromPoint = () => null;
});

describe("TiptapEditor", () => {
	it.each(BUTTON_NAMES)("has a toolbar button named %s", async (name) => {
		render(<TiptapEditor />);

		expect(await screen.findByRole("button", { name })).toBeInTheDocument();
	});

	it("starts with the given HTML as its content", async () => {
		render(<TiptapEditor value="<p>Starting <strong>text</strong></p>" />);

		const area = await editorArea();
		expect(area).toHaveTextContent("Starting text");
		expect(area.querySelector("strong")).toHaveTextContent("text");
	});

	it("reports typed text as HTML through onChange", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		render(<TiptapEditor onChange={onChange} />);

		await user.type(await editorArea(), "hello");

		await waitFor(() => expect(lastHtml(onChange)).toBe("<p>hello</p>"));
	});

	it("applies bold to the selected text, reports it, and returns focus to the text area", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		render(<TiptapEditor onChange={onChange} value="<p>hello</p>" />);
		const area = await editorArea();
		await user.click(area);
		await user.keyboard("{Control>}a{/Control}");

		await user.click(screen.getByRole("button", { name: "Bold" }));

		await waitFor(() =>
			expect(lastHtml(onChange)).toBe("<p><strong>hello</strong></p>")
		);
		await waitFor(() => expect(area).toHaveFocus());
	});

	it("removes bold when the button is used again on the same text", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		render(
			<TiptapEditor onChange={onChange} value="<p><strong>hello</strong></p>" />
		);
		const area = await editorArea();
		await user.click(area);
		await user.keyboard("{Control>}a{/Control}");

		await user.click(screen.getByRole("button", { name: "Bold" }));

		await waitFor(() => expect(lastHtml(onChange)).toBe("<p>hello</p>"));
	});

	it.each([
		["Italic", "<p><em>hello</em></p>"],
		["Strikethrough", "<p><s>hello</s></p>"],
		["H2", "<h2>hello</h2>"],
		["Quote", "<blockquote><p>hello</p></blockquote>"],
		["Align Center", '<p style="text-align: center;">hello</p>'],
	])("%s formats the line the cursor is in", async (name, html) => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		render(<TiptapEditor onChange={onChange} value="<p>hello</p>" />);
		await user.click(await editorArea());
		await user.keyboard("{Control>}a{/Control}");

		await user.click(screen.getByRole("button", { name }));

		await waitFor(() => expect(lastHtml(onChange)).toBe(html));
	});

	it.each([
		["Bullet List", "<ul><li><p>hello</p></li></ul>"],
		["Ordered List", "<ol><li><p>hello</p></li></ol>"],
	])("%s turns the line into a list", async (name, html) => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		render(<TiptapEditor onChange={onChange} value="<p>hello</p>" />);
		await user.click(await editorArea());

		await user.click(screen.getByRole("button", { name }));

		await waitFor(() => expect(lastHtml(onChange)).toBe(html));
	});

	it("offers Start typing... as the placeholder of an empty editor", async () => {
		render(<TiptapEditor />);

		const area = await editorArea();
		await waitFor(() =>
			expect(area.querySelector("[data-placeholder]")).toHaveAttribute(
				"data-placeholder",
				"Start typing..."
			)
		);
	});

	it("offers the given placeholder in an empty editor", async () => {
		render(<TiptapEditor placeholder="Write your notes" />);

		const area = await editorArea();
		await waitFor(() =>
			expect(area.querySelector("[data-placeholder]")).toHaveAttribute(
				"data-placeholder",
				"Write your notes"
			)
		);
	});

	it.each([
		["Align Left", "center", '<p style="text-align: left;">hello</p>'],
		["Align Right", "left", '<p style="text-align: right;">hello</p>'],
	])("%s sets the alignment of a paragraph that was %s", async (name, from, html) => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		const start =
			from === "left" ? "<p>hello</p>" : `<p style="text-align: ${from};">hello</p>`;
		render(<TiptapEditor onChange={onChange} value={start} />);
		await user.click(await editorArea());

		await user.click(screen.getByRole("button", { name }));

		await waitFor(() => expect(lastHtml(onChange)).toBe(html));
	});

	it("aligns a heading as well as a paragraph", async () => {
		const user = userEvent.setup();
		const onChange = vi.fn();
		render(<TiptapEditor onChange={onChange} value="<h2>hello</h2>" />);
		await user.click(await editorArea());

		await user.click(screen.getByRole("button", { name: "Align Center" }));

		await waitFor(() =>
			expect(lastHtml(onChange)).toBe(
				'<h2 style="text-align: center;">hello</h2>'
			)
		);
	});

	it.each([
		[1],
		[2],
		[3],
	])("describes the H%i button by its full heading name", async (level) => {
		render(<TiptapEditor />);

		expect(
			await screen.findByRole("button", { name: `H${level}` })
		).toHaveAccessibleDescription(`Heading ${level}`);
	});

	it("works without an onChange handler", async () => {
		const user = userEvent.setup();
		const onError = vi.fn((event: ErrorEvent) => event.preventDefault());
		window.addEventListener("error", onError);
		render(<TiptapEditor />);

		await user.type(await editorArea(), "hello");
		window.removeEventListener("error", onError);

		expect(await editorArea()).toHaveTextContent("hello");
		expect(onError).not.toHaveBeenCalled();
	});

	it("never submits a surrounding form from a toolbar button", async () => {
		const user = userEvent.setup();
		const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
		render(
			<form onSubmit={onSubmit}>
				<TiptapEditor value="<p>hello</p>" />
			</form>
		);

		for (const name of BUTTON_NAMES) {
			await user.click(await screen.findByRole("button", { name }));
		}

		expect(onSubmit).not.toHaveBeenCalled();
	});
});
