import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Stand-in executables for shell-script tests. Each stub appends one line per
 * call to a shared log: its own name, its process id, NODE_PATH and its
 * arguments. A stub exits 1 when STUB_FAIL_ON is set and its arguments
 * contain that text, and 0 otherwise, after running any extra shell given
 * for it (for example, printing what the real command would print).
 */

export interface StubCall {
	args: string[];
	name: string;
	nodePath: string;
	pid: number;
}

export interface StubSandbox {
	/** The folder holding the stubs; put it first on PATH. */
	readonly bin: string;
	calls(): StubCall[];
	/** The environment a script under test should run with. */
	env(extra?: Record<string, string>): Record<string, string>;
	remove(): void;
	readonly root: string;
}

function stubSource(name: string, extra: string): string {
	return [
		"#!/bin/sh",
		`line="${name}	$$	\${NODE_PATH-}"`,
		'for arg in "$@"; do line="$line	$arg"; done',
		'printf \'%s\\n\' "$line" >> "$STUB_LOG"',
		extra,
		'if [ -n "$STUB_FAIL_ON" ]; then',
		'  case "$*" in *"$STUB_FAIL_ON"*) exit 1 ;; esac',
		"fi",
		"exit 0",
		"",
	].join("\n");
}

function parseCall(line: string): StubCall {
	const [name = "", pid = "0", nodePath = "", ...args] = line.split("\t");
	return { name, pid: Number(pid), nodePath, args };
}

/** A temporary folder with a stub for each named command. */
export function createStubSandbox(stubs: Record<string, string>): StubSandbox {
	const root = mkdtempSync(path.join(os.tmpdir(), "command-stubs-"));
	const bin = path.join(root, "bin");
	const log = path.join(root, "calls.log");
	mkdirSync(bin);
	writeFileSync(log, "");
	for (const [name, extra] of Object.entries(stubs)) {
		writeExecutable(path.join(bin, name), stubSource(name, extra));
	}
	return {
		root,
		bin,
		calls: () =>
			readFileSync(log, "utf8")
				.split("\n")
				.filter((line) => line.length > 0)
				.map(parseCall),
		env: (extra = {}) => ({
			PATH: `${bin}:/usr/bin:/bin`,
			HOME: root,
			STUB_LOG: log,
			...extra,
		}),
		remove: () => rmSync(root, { recursive: true, force: true }),
	};
}

export function writeExecutable(file: string, content: string): void {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, content);
	chmodSync(file, 0o755);
}

export interface ScriptRun {
	pid: number;
	status: number | null;
	stderr: string;
	stdout: string;
}

/** Runs a script with exactly the given environment, and nothing inherited. */
export function runScript(
	shell: string,
	args: string[],
	options: { cwd: string; env: Record<string, string> }
): ScriptRun {
	const env: NodeJS.ProcessEnv = { NODE_ENV: "test", ...options.env };
	const result = spawnSync(shell, args, {
		cwd: options.cwd,
		env,
		encoding: "utf8",
		timeout: 30_000,
	});
	if (result.error) {
		throw result.error;
	}
	return {
		pid: result.pid,
		status: result.status,
		stdout: result.stdout,
		stderr: result.stderr,
	};
}

/** The repository's copy of a script, as text, failing if it is missing. */
export function repoScript(relative: string): string {
	const file = path.join(process.cwd(), relative);
	if (!existsSync(file)) {
		throw new Error(`${relative} does not exist`);
	}
	return readFileSync(file, "utf8");
}
