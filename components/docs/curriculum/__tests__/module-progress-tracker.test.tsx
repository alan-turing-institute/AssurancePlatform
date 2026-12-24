import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { ModuleProgressProvider } from "../module-progress-context";
import ModuleProgressTracker from "../module-progress-tracker";
import { createTask, TaskType } from "../task-registry";

const readTheGoal = createTask({
	id: "read",
	title: "Read the goal",
	type: TaskType.READ,
	autoTrack: false,
});

const openTheCase = createTask({
	id: "open",
	title: "Open the case",
	type: TaskType.INTERACT,
	autoTrack: true,
});

// `createTask` takes no hint and no absent page, so both are set here.
const tasks = [
	{ ...readTheGoal, hint: "Look at G1", page: undefined },
	{ ...openTheCase, page: undefined },
];

const renderExpandedTracker = async () => {
	const user = userEvent.setup();
	render(
		<ModuleProgressProvider courseId="c" moduleId="m" tasks={tasks}>
			<ModuleProgressTracker />
		</ModuleProgressProvider>
	);

	await user.click(screen.getByTitle("Show progress tracker"));
	await user.click(screen.getByRole("button", { name: "Expand tracker" }));
	return user;
};

describe("ModuleProgressTracker", () => {
	it("keeps one name on a task's hint button, open or closed", async () => {
		const user = await renderExpandedTracker();

		const hint = screen.getByRole("button", { name: "Hint: Read the goal" });
		expect(hint).toHaveAttribute("aria-expanded", "false");
		await user.click(hint);
		expect(hint).toHaveAccessibleName("Hint: Read the goal");
		expect(hint).toHaveAttribute("aria-expanded", "true");
	});

	it("names each task's circle by whether the learner can press it", async () => {
		const user = await renderExpandedTracker();

		expect(
			screen.getByRole("button", { name: "Not done yet: Open the case" })
		).toBeDisabled();

		await user.click(
			screen.getByRole("button", { name: "Mark as done: Read the goal" })
		);
		expect(
			screen.getByRole("button", { name: "Done: Read the goal" })
		).toBeInTheDocument();
	});
});
