import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

/**
 * The image build passes no sign-in secrets as build arguments, and every
 * build-and-push step writes the minimal build record, so a build argument
 * value can never be stored with the published image.
 */

interface Step {
	name?: string;
	uses?: string;
	with?: Record<string, unknown>;
}
interface Workflow {
	jobs: Record<string, { steps?: Step[] }>;
}

// Any repository secret whose name contains SECRET (including staging variants).
const SECRET_REFERENCE = /secrets\.\w*SECRET\w*/i;

function buildPushSteps(): Step[] {
	const workflow = parse(
		readFileSync(
			path.resolve(process.cwd(), ".github/workflows/build.yaml"),
			"utf8"
		)
	) as Workflow;
	return Object.values(workflow.jobs)
		.flatMap((job) => job.steps ?? [])
		.filter((step) => step.uses?.startsWith("docker/build-push-action@"));
}

describe("image build configuration", () => {
	it("finds the build-and-push steps", () => {
		expect(buildPushSteps().length).toBeGreaterThan(0);
	});

	it("passes no secret ending SECRET as a build argument", () => {
		for (const step of buildPushSteps()) {
			const buildArgs = String(step.with?.["build-args"] ?? "");
			expect(buildArgs, step.name).not.toMatch(SECRET_REFERENCE);
		}
	});

	it("writes the minimal build record on every build-and-push step", () => {
		for (const step of buildPushSteps()) {
			expect(step.with?.provenance, step.name).toBe("mode=min");
		}
	});
});
