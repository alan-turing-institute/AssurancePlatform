import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
	renderWithoutProviders,
	screen,
	waitFor,
	within,
} from "@/src/__tests__/utils/test-utils";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "./tooltip";

// Regex constants for text matching
const HOVER_ME_REGEX = /hover me/i;
const TOOLTIP_TEXT_REGEX = /tooltip text/i;
const CLICK_ME_REGEX = /click me/i;
const CUSTOM_TOOLTIP_REGEX = /custom tooltip/i;
const DISABLED_BUTTON_REGEX = /disabled button/i;

describe("Tooltip", () => {
	it("should render trigger element", () => {
		renderWithoutProviders(
			<TooltipProvider delayDuration={0}>
				<Tooltip>
					<TooltipTrigger>Hover me</TooltipTrigger>
					<TooltipContent>
						<p>Tooltip text</p>
					</TooltipContent>
				</Tooltip>
			</TooltipProvider>
		);

		const trigger = screen.getByText(HOVER_ME_REGEX);
		expect(trigger).toBeInTheDocument();
	});

	it("should show tooltip on hover", async () => {
		const user = userEvent.setup();

		renderWithoutProviders(
			<TooltipProvider delayDuration={0}>
				<Tooltip>
					<TooltipTrigger>Hover me</TooltipTrigger>
					<TooltipContent>
						<p>Tooltip text</p>
					</TooltipContent>
				</Tooltip>
			</TooltipProvider>
		);

		const trigger = screen.getByText(HOVER_ME_REGEX);

		// Tooltip should not be visible initially
		expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

		// Hover over trigger
		await user.hover(trigger);

		// Tooltip should appear
		expect(await screen.findByRole("tooltip")).toHaveTextContent(
			TOOLTIP_TEXT_REGEX
		);
	});

	it("should render with custom content", async () => {
		const user = userEvent.setup();

		renderWithoutProviders(
			<TooltipProvider delayDuration={0}>
				<Tooltip>
					<TooltipTrigger>Hover me</TooltipTrigger>
					<TooltipContent>
						<div>
							<h3>Custom Title</h3>
							<p>Custom description</p>
						</div>
					</TooltipContent>
				</Tooltip>
			</TooltipProvider>
		);

		const trigger = screen.getByText(HOVER_ME_REGEX);
		await user.hover(trigger);

		const tooltip = await screen.findByRole("tooltip");
		expect(within(tooltip).getByText("Custom Title")).toBeInTheDocument();
		expect(within(tooltip).getByText("Custom description")).toBeInTheDocument();
	});

	it("should accept custom className on TooltipContent", async () => {
		const user = userEvent.setup();

		renderWithoutProviders(
			<TooltipProvider delayDuration={0}>
				<Tooltip>
					<TooltipTrigger>Hover me</TooltipTrigger>
					<TooltipContent
						className="custom-tooltip-class"
						data-testid="tooltip-box"
					>
						<p>Custom tooltip</p>
					</TooltipContent>
				</Tooltip>
			</TooltipProvider>
		);

		const trigger = screen.getByText(HOVER_ME_REGEX);
		await user.hover(trigger);

		expect(await screen.findByRole("tooltip")).toHaveTextContent(
			CUSTOM_TOOLTIP_REGEX
		);
		expect(screen.getByTestId("tooltip-box")).toHaveClass(
			"custom-tooltip-class"
		);
	});

	it("should work with button as trigger", async () => {
		const user = userEvent.setup();
		const handleClick = vi.fn();

		renderWithoutProviders(
			<TooltipProvider delayDuration={0}>
				<Tooltip>
					<TooltipTrigger asChild>
						<button onClick={handleClick} type="button">
							Click me
						</button>
					</TooltipTrigger>
					<TooltipContent>
						<p>Button tooltip</p>
					</TooltipContent>
				</Tooltip>
			</TooltipProvider>
		);

		const button = screen.getByRole("button", { name: CLICK_ME_REGEX });

		// Should show tooltip on hover
		await user.hover(button);
		expect(await screen.findByRole("tooltip")).toHaveTextContent(
			"Button tooltip"
		);

		// Should still handle click
		await user.click(button);
		expect(handleClick).toHaveBeenCalledTimes(1);
	});

	it("should support custom sideOffset", async () => {
		const user = userEvent.setup();

		renderWithoutProviders(
			<TooltipProvider delayDuration={0}>
				<Tooltip>
					<TooltipTrigger>Hover me</TooltipTrigger>
					<TooltipContent sideOffset={10}>
						<p>Offset tooltip</p>
					</TooltipContent>
				</Tooltip>
			</TooltipProvider>
		);

		const trigger = screen.getByText(HOVER_ME_REGEX);
		await user.hover(trigger);

		expect(await screen.findByRole("tooltip")).toHaveTextContent(
			"Offset tooltip"
		);
	});

	it("should have proper styling classes", async () => {
		const user = userEvent.setup();

		renderWithoutProviders(
			<TooltipProvider delayDuration={0}>
				<Tooltip>
					<TooltipTrigger>Hover me</TooltipTrigger>
					<TooltipContent data-testid="tooltip-box">
						<p>Styled tooltip</p>
					</TooltipContent>
				</Tooltip>
			</TooltipProvider>
		);

		const trigger = screen.getByText(HOVER_ME_REGEX);
		await user.hover(trigger);

		expect(await screen.findByRole("tooltip")).toHaveTextContent(
			"Styled tooltip"
		);
		expect(screen.getByTestId("tooltip-box")).toHaveClass(
			"z-50",
			"overflow-hidden",
			"rounded-md",
			"border",
			"bg-popover",
			"px-3",
			"py-1.5",
			"text-popover-foreground",
			"text-sm",
			"shadow-md"
		);
	});

	it("should handle disabled trigger", async () => {
		const user = userEvent.setup();

		renderWithoutProviders(
			<TooltipProvider delayDuration={0}>
				<Tooltip>
					<TooltipTrigger asChild>
						<button disabled type="button">
							Disabled button
						</button>
					</TooltipTrigger>
					<TooltipContent>
						<p>Disabled tooltip</p>
					</TooltipContent>
				</Tooltip>
			</TooltipProvider>
		);

		const button = screen.getByRole("button", { name: DISABLED_BUTTON_REGEX });
		expect(button).toBeDisabled();

		// Hover disabled button
		await user.hover(button);

		// Tooltip should still appear for disabled elements
		expect(await screen.findByRole("tooltip")).toHaveTextContent(
			"Disabled tooltip"
		);
	});

	it("needs a TooltipProvider around it", () => {
		expect(() => {
			renderWithoutProviders(
				<Tooltip>
					<TooltipTrigger>No provider</TooltipTrigger>
					<TooltipContent>
						<p>This won't show</p>
					</TooltipContent>
				</Tooltip>
			);
		}).toThrow("TooltipProvider");
	});

	it("should handle side prop on TooltipContent", async () => {
		const user = userEvent.setup();

		renderWithoutProviders(
			<TooltipProvider delayDuration={0}>
				<Tooltip>
					<TooltipTrigger>Hover me</TooltipTrigger>
					<TooltipContent side="bottom">
						<p>Bottom tooltip</p>
					</TooltipContent>
				</Tooltip>
			</TooltipProvider>
		);

		const trigger = screen.getByText(HOVER_ME_REGEX);
		await user.hover(trigger);

		expect(await screen.findByRole("tooltip")).toHaveTextContent(
			"Bottom tooltip"
		);
	});

	it("should handle align prop on TooltipContent", async () => {
		const user = userEvent.setup();

		renderWithoutProviders(
			<TooltipProvider delayDuration={0}>
				<Tooltip>
					<TooltipTrigger>Hover me</TooltipTrigger>
					<TooltipContent align="start">
						<p>Start aligned tooltip</p>
					</TooltipContent>
				</Tooltip>
			</TooltipProvider>
		);

		const trigger = screen.getByText(HOVER_ME_REGEX);
		await user.hover(trigger);

		expect(await screen.findByRole("tooltip")).toHaveTextContent(
			"Start aligned tooltip"
		);
	});
});
