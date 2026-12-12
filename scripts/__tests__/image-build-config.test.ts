import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

/**
 * Image build configuration, read from the workflow and Dockerfile
 * themselves: the image is built with no build arguments, and every
 * build-and-push step sets a minimal build record.
 */

interface WorkflowStep {
	name?: string;
	run?: string;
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

const dockerfile = readFileSync(
	path.resolve(process.cwd(), "Dockerfile"),
	"utf8"
);

const allSteps = Object.values(workflow.jobs).flatMap((job) => job.steps ?? []);

const buildSteps = allSteps.filter((step) =>
	step.uses?.startsWith("docker/build-push-action@")
);

const SETTING_ARG_LINE =
	/^ARG\s+(GITHUB_APP_CLIENT_ID|GITHUB_APP_CLIENT_SECRET|GOOGLE_CLIENT_ID|GOOGLE_CLIENT_SECRET|NEXTAUTH_SECRET|NEXTAUTH_URL)\b/i;

describe("image build configuration", () => {
	it("finds the build-and-push steps", () => {
		expect(buildSteps.length).toBeGreaterThan(0);
	});

	it("sets no build arguments on any build-and-push step", () => {
		const offending = buildSteps
			.filter((step) => step.with?.["build-args"] !== undefined)
			.map((step) => step.name);

		expect(offending).toEqual([]);
	});

	it("passes no --build-arg in any workflow script", () => {
		const offending = allSteps
			.filter((step) => step.run?.includes("--build-arg"))
			.map((step) => step.name ?? step.run);

		expect(offending).toEqual([]);
	});

	it("declares no sign-in or session setting as a Dockerfile ARG", () => {
		const declared = dockerfile
			.split("\n")
			.map((line) => line.trim())
			.filter((line) => SETTING_ARG_LINE.test(line));

		expect(declared).toEqual([]);
	});

	it("sets provenance mode=min on every build-and-push step", () => {
		const missing = buildSteps
			.filter((step) => step.with?.provenance !== "mode=min")
			.map((step) => step.name);

		expect(missing).toEqual([]);
	});
});
