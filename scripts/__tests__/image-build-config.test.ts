import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

/**
 * The image is built with no build arguments: sign-in settings are supplied
 * when the container runs, and every build-and-push step writes the minimal
 * build record, so no build argument value can be stored with the image.
 */

interface Step {
	name?: string;
	run?: string;
	uses?: string;
	with?: Record<string, unknown>;
}
interface Workflow {
	jobs: Record<string, { steps?: Step[] }>;
}

const SIGN_IN_ARG_LINE =
	/^\s*ARG\s+(GITHUB_APP_CLIENT_ID|GITHUB_APP_CLIENT_SECRET|GOOGLE_CLIENT_ID|GOOGLE_CLIENT_SECRET|NEXTAUTH_SECRET|NEXTAUTH_URL)\b/m;

function readRepoFile(relativePath: string): string {
	return readFileSync(path.resolve(process.cwd(), relativePath), "utf8");
}

function allSteps(): Step[] {
	const workflow = parse(
		readRepoFile(".github/workflows/build.yaml")
	) as Workflow;
	return Object.values(workflow.jobs).flatMap((job) => job.steps ?? []);
}

function buildPushSteps(): Step[] {
	return allSteps().filter((step) =>
		step.uses?.startsWith("docker/build-push-action@")
	);
}

describe("image build configuration", () => {
	it("finds at least one build-and-push step", () => {
		expect(buildPushSteps().length).toBeGreaterThan(0);
	});

	it("passes no build arguments on any build-and-push step", () => {
		const withBuildArgs = buildPushSteps()
			.filter((step) => step.with?.["build-args"] !== undefined)
			.map((step) => step.name);
		expect(withBuildArgs).toEqual([]);
	});

	it("writes the minimal build record on every build-and-push step", () => {
		const withoutMinimalRecord = buildPushSteps()
			.filter((step) => step.with?.provenance !== "mode=min")
			.map((step) => step.name);
		expect(withoutMinimalRecord).toEqual([]);
	});

	it("passes no --build-arg flag from a run script", () => {
		const offenders = allSteps()
			.filter((step) => step.run?.includes("--build-arg"))
			.map((step) => step.name);
		expect(offenders).toEqual([]);
	});

	it("declares no sign-in build argument in the Dockerfile", () => {
		expect(readRepoFile("Dockerfile")).not.toMatch(SIGN_IN_ARG_LINE);
	});
});
