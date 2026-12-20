/**
 * scripts/ci/plan.mjs: tier selection per event and the conservative docs-only classification.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { classifyChange, planCi } from "../scripts/ci/plan.mjs";

const code = ["src/app/page.tsx"];
const jobs = (plan: ReturnType<typeof planCi>) => [plan.run_quality, plan.run_qa, plan.run_standalone, plan.run_windows];

test("draft pull request runs quality only", () => {
	const plan = planCi({ eventName: "pull_request", action: "opened", draft: true, files: code });
	assert.equal(plan.tier, "fast");
	assert.deepEqual(jobs(plan), [true, false, false, false]);
});

test("ready pull request adds QA", () => {
	const plan = planCi({ eventName: "pull_request", action: "synchronize", files: code });
	assert.equal(plan.tier, "standard");
	assert.deepEqual(jobs(plan), [true, true, false, false]);
});

test("ci:deep label runs everything, also on a draft or a docs-only change", () => {
	for (const extra of [{ draft: true }, { files: ["docs/a.md"] }]) {
		const plan = planCi({ eventName: "pull_request", action: "labeled", label: "ci:deep", labels: ["ci:deep"], files: code, ...extra });
		assert.equal(plan.tier, "deep");
		assert.deepEqual(jobs(plan), [true, true, true, true]);
		assert.equal(plan.verify_args, "");
	}
});

test("another label is a no-op", () => {
	const plan = planCi({ eventName: "pull_request", action: "labeled", label: "bug", labels: ["bug"], files: code });
	assert.equal(plan.noop, true);
	assert.deepEqual(jobs(plan), [false, false, false, false]);
	assert.match(plan.reason, /not ci:deep/);
});

test("push to main or dev, and an unknown event, run the full matrix", () => {
	for (const eventName of ["push", "schedule"]) {
		const plan = planCi({ eventName, files: ["docs/a.md"] });
		assert.equal(plan.tier, "deep");
		assert.equal(plan.change_class, "code");
		assert.deepEqual(jobs(plan), [true, true, true, true]);
	}
});

test("explicit tier from dispatch or call wins and ignores docs classification", () => {
	for (const eventName of ["workflow_dispatch", "workflow_call", "pull_request"]) {
		assert.deepEqual(jobs(planCi({ eventName, tierInput: "fast", files: ["README.md"] })), [true, false, false, false]);
		assert.deepEqual(jobs(planCi({ eventName, tierInput: "standard", files: ["README.md"] })), [true, true, false, false]);
		const deep = planCi({ eventName, tierInput: "deep", files: ["docs/a.md"] });
		assert.deepEqual(jobs(deep), [true, true, true, true]);
		assert.equal(deep.change_class, "code");
	}
	assert.throws(() => planCi({ eventName: "workflow_dispatch", tierInput: "bogus" }), /unknown tier/);
});

test("docs-only pull request keeps quality without tests and skips the rest", () => {
	const plan = planCi({ eventName: "pull_request", action: "opened", files: ["docs/a.md", "CONTRIBUTING.md", "docs/assets/x.png"] });
	assert.equal(plan.change_class, "docs");
	assert.equal(plan.verify_args, "--skip=tests");
	assert.deepEqual(jobs(plan), [true, false, false, false]);
});

test("mixed pull request is code", () => {
	const plan = planCi({ eventName: "pull_request", action: "opened", files: ["docs/a.md", "src/x.ts"] });
	assert.equal(plan.change_class, "code");
	assert.equal(plan.verify_args, "");
	assert.equal(plan.run_qa, true);
});

test("classifyChange is conservative", () => {
	assert.equal(classifyChange(null), "code");
	assert.equal(classifyChange([]), "code");
	assert.equal(classifyChange(["docs/a.md", "LICENSE", "LICENSE-FSRS.txt", "SECURITY.md"]), "docs");
	for (const file of [
		"README.md", "THIRD-PARTY.md", "AGENTS.md", "CLAUDE.md", "package.json", "package-lock.json", "plugins/x/package.json",
		"src/agent/system-prompt.md", "skills/learnharness-plugins/SKILL.md", "docs/plugin-authoring.md", "docs/plugin-api/README.md",
		"docs/dialog-overlay-contract.md", "docs/pill-buttons.md", "docs/compaction-accounting.md", "docs/parakeet-model.md",
		"docs/licenses/onnxruntime.txt", "examples/plugins/a/README.md", "tests/fixtures/a.md", "scripts/notes.md", ".github/x.md",
		".claude/a.md", ".agents/a.md", "t3.json", "docs/a.ts", "next.config.ts",
	]) assert.equal(classifyChange(["docs/a.md", file]), "code", file);
});

test("CLI writes step outputs", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-plan-"));
	const out = path.join(dir, "out");
	execFileSync("node", ["scripts/ci/plan.mjs"], {
		env: { ...process.env, GITHUB_OUTPUT: out, EVENT_NAME: "pull_request", EVENT_ACTION: "opened", PR_DRAFT: "false", PR_LABELS: "[]", CHANGED_FILES: "docs/a.md\n" },
		stdio: "pipe",
	});
	const text = fs.readFileSync(out, "utf8");
	assert.match(text, /^tier=standard$/m);
	assert.match(text, /^change_class=docs$/m);
	assert.match(text, /^run_qa=false$/m);
	fs.rmSync(dir, { recursive: true });
});
