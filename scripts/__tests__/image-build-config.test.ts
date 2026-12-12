import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

/**
 * Image build configuration, read from the workflow and Dockerfile
 * themselves: only the runtime selector is passed as a build argument, and
 * every build-and-push step sets a minimal build record.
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

const ALLOWED_BUILD_ARGS = ["RUNTIME"];

const RUNTIME_VALUE = /^(node|bun|\$\{\{\s*matrix\.runtime\s*\}\})$/;

const EXTRA_BUILD_INPUT_KEYS = [
	"secrets",
	"secret-envs",
	"secret-files",
	"build-contexts",
];

const SETTING_ARG_LINE =
	/^ARG\s+(GITHUB_APP_CLIENT_ID|GITHUB_APP_CLIENT_SECRET|GOOGLE_CLIENT_ID|GOOGLE_CLIENT_SECRET|NEXTAUTH_SECRET|NEXTAUTH_URL)\b/i;

describe("image build configuration", () => {
	it("finds the build-and-push steps", () => {
		expect(buildSteps.length).toBeGreaterThan(0);
	});

	it("passes only the runtime selector as a build argument on any build-and-push step", () => {
		const offending = buildSteps.flatMap((step) => {
			const raw = step.with?.["build-args"];
			if (raw === undefined) {
				return [];
			}
			if (typeof raw !== "string") {
				return [`${step.name}: build-args is not a string`];
			}
			return raw
				.split("\n")
				.map((line) => line.trim())
				.filter((line) => line !== "")
				.flatMap((line) => {
					const eq = line.indexOf("=");
					const name = eq === -1 ? line : line.slice(0, eq);
					const value = eq === -1 ? "" : line.slice(eq + 1);
					return ALLOWED_BUILD_ARGS.includes(name) && RUNTIME_VALUE.test(value)
						? []
						: [`${step.name}: ARG ${name}`];
				});
		});

		expect(offending).toEqual([]);
	});

	it("passes only the runtime selector with --build-arg in any workflow script", () => {
		const offending = allSteps.flatMap((step) => {
			const script = step.run ?? "";
			const bad = [...script.matchAll(/--build-arg(?:\s+|=)(\S*)/g)].filter(
				(match) => {
					const arg = match[1] ?? "";
					return !(
						arg.startsWith("RUNTIME=") &&
						RUNTIME_VALUE.test(arg.slice("RUNTIME=".length))
					);
				}
			);
			return bad.length > 0 ? [step.name ?? script] : [];
		});

		expect(offending).toEqual([]);
	});

	it("passes no other build inputs to any build-and-push step", () => {
		const offending = buildSteps.flatMap((step) =>
			EXTRA_BUILD_INPUT_KEYS.filter(
				(key) => step.with !== undefined && key in step.with
			).map((key) => `${step.name}: ${key}`)
		);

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
