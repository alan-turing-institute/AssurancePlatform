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

// `createTask` takes no hint and no absent page, so both are set here.
const tasks = [{ ...readTheGoal, hint: "Look at G1", page: undefined }];

describe("ModuleProgressTracker", () => {
	it("names each task's circle and hint button", async () => {
		const user = userEvent.setup();
		render(
			<ModuleProgressProvider courseId="c" moduleId="m" tasks={tasks}>
				<ModuleProgressTracker />
			</ModuleProgressProvider>
		);

		await user.click(screen.getByTitle("Show progress tracker"));
		await user.click(screen.getByRole("button", { name: "Expand tracker" }));

		const hint = screen.getByRole("button", { name: "Show hint" });
		expect(hint).toHaveAttribute("aria-expanded", "false");
		await user.click(hint);
		expect(screen.getByRole("button", { name: "Hide hint" })).toHaveAttribute(
			"aria-expanded",
			"true"
		);

		await user.click(
			screen.getByRole("button", { name: "Mark as done: Read the goal" })
		);
		expect(
			screen.getByRole("button", { name: "Done: Read the goal" })
		).toBeInTheDocument();
	});
});
