import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { InviteLinkPanel } from "../_case-sharing/invite-link-panel";

const URL_TEXT = "https://tea.test/invite/abc";

function renderPanel(copied = false) {
	const onCopy = vi.fn();
	const onClear = vi.fn();
	const view = render(
		<InviteLinkPanel
			copied={copied}
			inviteUrl={URL_TEXT}
			onClear={onClear}
			onCopy={onCopy}
		/>
	);
	return { onCopy, onClear, ...view };
}

describe("InviteLinkPanel", () => {
	it("says the user was not found and shows the link in a read-only box", () => {
		renderPanel();

		expect(
			screen.getByText("User not found. Share this invite link with them:")
		).toBeInTheDocument();
		const box = screen.getByRole("textbox");
		expect(box).toHaveValue(URL_TEXT);
		expect(box).toHaveAttribute("readonly");
	});

	it("asks to copy the link when Copy invite link is activated", async () => {
		const user = userEvent.setup();
		const { onCopy } = renderPanel();

		await user.click(screen.getByRole("button", { name: "Copy invite link" }));

		expect(onCopy).toHaveBeenCalledTimes(1);
	});

	it("names the copy button Copied once the link is copied", () => {
		renderPanel(true);

		expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Copy invite link" })
		).not.toBeInTheDocument();
	});

	it("asks to clear when Share with someone else is activated", async () => {
		const user = userEvent.setup();
		const { onClear } = renderPanel();

		await user.click(
			screen.getByRole("button", { name: "Share with someone else" })
		);

		expect(onClear).toHaveBeenCalledTimes(1);
	});
});
