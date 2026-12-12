import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

/**
 * Image build configuration, read from the workflow file itself: no build
 * argument takes a repository secret whose name ends in SECRET, and every
 * build-and-push step sets a minimal build record.
 */

interface WorkflowStep {
	name?: string;
	uses?: string;
	with?: Record<string, unknown>;
}

interface Workflow {
	jobs: Record<string, { steps?: WorkflowStep[] }>;
}

const workflow = parse(
	readFileSync(
		path.resolve(process.cwd(), ".github/workflows/build.yaml"),
		"utf8"
	)
) as Workflow;

const buildSteps = Object.values(workflow.jobs)
	.flatMap((job) => job.steps ?? [])
	.filter((step) => step.uses?.startsWith("docker/build-push-action@"));

const SECRET_REFERENCE = /secrets\.[A-Za-z0-9_]*SECRET\b/;

describe("image build configuration", () => {
	it("finds the build-and-push steps", () => {
		expect(buildSteps.length).toBeGreaterThan(0);
	});

	it("passes no repository secret ending in SECRET as a build argument", () => {
		const offending = buildSteps
			.filter((step) =>
				SECRET_REFERENCE.test(String(step.with?.["build-args"] ?? ""))
			)
			.map((step) => step.name);

		expect(offending).toEqual([]);
	});

	it("sets provenance mode=min on every build-and-push step", () => {
		const missing = buildSteps
			.filter((step) => step.with?.provenance !== "mode=min")
			.map((step) => step.name);

		expect(missing).toEqual([]);
	});
});
