/**
 * scripts/ci/plan.mjs: tier selection per event and the conservative docs-only classification.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { classifyChange, planCi, prFiles } from "../scripts/ci/plan.mjs";

const code = ["src/app/page.tsx"];
const jobs = (plan: ReturnType<typeof planCi>) => [plan.run_quality, plan.run_qa, plan.run_qa_macos, plan.run_standalone, plan.run_windows];

test("draft pull request runs quality only", () => {
	const plan = planCi({ eventName: "pull_request", draft: true, files: code });
	assert.equal(plan.tier, "fast");
	assert.deepEqual(jobs(plan), [true, false, false, false, false]);
});

test("ready pull request adds QA", () => {
	const plan = planCi({ eventName: "pull_request", files: code });
	assert.equal(plan.tier, "standard");
	assert.deepEqual(jobs(plan), [true, true, false, false, false]);
});

test("ci:deep label runs everything, also on a draft or a docs-only change", () => {
	for (const extra of [{ draft: true }, { files: ["docs/a.md"] }]) {
		const plan = planCi({ eventName: "pull_request", labels: ["ci:deep"], files: code, ...extra });
		assert.equal(plan.tier, "deep");
		assert.deepEqual(jobs(plan), [true, true, true, true, true]);
		assert.equal(plan.verify_args, "");
	}
});

test("push to main or dev, and an unknown event, run the full matrix", () => {
	for (const eventName of ["push", "schedule"]) {
		const plan = planCi({ eventName, files: ["docs/a.md"] });
		assert.equal(plan.tier, "deep");
		assert.equal(plan.change_class, "code");
		assert.deepEqual(jobs(plan), [true, true, true, true, true]);
	}
});

test("explicit tier from dispatch or call wins and ignores docs classification", () => {
	for (const eventName of ["workflow_dispatch", "workflow_call", "pull_request"]) {
		assert.deepEqual(jobs(planCi({ eventName, tierInput: "fast", files: ["README.md"] })), [true, false, false, false, false]);
		assert.deepEqual(jobs(planCi({ eventName, tierInput: "standard", files: ["README.md"] })), [true, true, false, false, false]);
		const deep = planCi({ eventName, tierInput: "deep", files: ["docs/a.md"] });
		assert.deepEqual(jobs(deep), [true, true, true, true, true]);
		assert.equal(deep.change_class, "code");
	}
	assert.throws(() => planCi({ eventName: "workflow_dispatch", tierInput: "bogus" }), /unknown tier/);
});

test("docs-only pull request keeps quality without tests and skips the rest", () => {
	const plan = planCi({ eventName: "pull_request", files: ["docs/a.md", "CONTRIBUTING.md", "docs/assets/x.png"] });
	assert.equal(plan.change_class, "docs");
	assert.equal(plan.verify_args, "--skip=tests");
	assert.deepEqual(jobs(plan), [true, false, false, false, false]);
});

test("mixed pull request is code", () => {
	const plan = planCi({ eventName: "pull_request", files: ["docs/a.md", "src/x.ts"] });
	assert.equal(plan.change_class, "code");
	assert.equal(plan.verify_args, "");
	assert.equal(plan.run_qa, true);
});

test("classifyChange is conservative", () => {
	assert.equal(classifyChange(null), "code");
	assert.equal(classifyChange([]), "code");
	assert.equal(classifyChange(["docs/a.md", "LICENSE", "LICENSE-FSRS.txt", "SECURITY.md"]), "docs");
	for (const file of [
		"README.md", "THIRD-PARTY.md", "AGENTS.md", "DESIGN.md", "components/AGENTS.md", "electron/AGENTS.md", "CLAUDE.md", "package.json", "package-lock.json", "plugins/x/package.json",
		"src/agent/system-prompt.md", "skills/learnharness-plugins/SKILL.md", "docs/plugin-authoring.md", "docs/plugin-api/README.md",
		"docs/dialog-overlay-contract.md", "docs/pill-buttons.md", "docs/compaction-accounting.md", "docs/parakeet-model.md", "docs/agent-tooling.md",
		"docs/licenses/onnxruntime.txt", "examples/plugins/a/README.md", "tests/fixtures/a.md", "scripts/notes.md", ".github/x.md",
		".claude/a.md", ".agents/a.md", "t3.json", "docs/a.ts", "next.config.ts",
	]) assert.equal(classifyChange(["docs/a.md", file]), "code", file);
	assert.equal(classifyChange(["docs/agent-tooling.md"]), "code");
});

test("a rename out of a protected path lists the old path, so it is not docs-only", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-plan-rename-"));
	const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir, stdio: "pipe" });
	git("init", "-q");
	fs.mkdirSync(path.join(dir, "scripts"));
	fs.mkdirSync(path.join(dir, "docs"));
	fs.writeFileSync(path.join(dir, "scripts/tool.md"), "# tool\n".repeat(20));
	git("add", "."); git("commit", "-qm", "base");
	git("mv", "scripts/tool.md", "docs/tool.md"); git("commit", "-qm", "move");
	const files = prFiles(dir).sort();
	assert.deepEqual(files, ["docs/tool.md", "scripts/tool.md"]);
	assert.equal(classifyChange(files), "code");
	fs.rmSync(dir, { recursive: true });
});

test("a null label list means no labels", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-plan-"));
	const out = path.join(dir, "out");
	execFileSync("node", ["scripts/ci/plan.mjs"], { env: { ...process.env, GITHUB_OUTPUT: out, EVENT_NAME: "pull_request", PR_LABELS: "null", CHANGED_FILES: "src/a.ts\n" }, stdio: "pipe" });
	assert.match(fs.readFileSync(out, "utf8"), /^tier=standard$/m);
	fs.rmSync(dir, { recursive: true });
});

test("CLI writes step outputs", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-plan-"));
	const out = path.join(dir, "out");
	execFileSync("node", ["scripts/ci/plan.mjs"], {
		env: { ...process.env, GITHUB_OUTPUT: out, EVENT_NAME: "pull_request", PR_DRAFT: "false", PR_LABELS: "[]", CHANGED_FILES: "docs/a.md\n" },
		stdio: "pipe",
	});
	const text = fs.readFileSync(out, "utf8");
	assert.match(text, /^tier=standard$/m);
	assert.match(text, /^change_class=docs$/m);
	assert.match(text, /^run_qa=false$/m);
	fs.rmSync(dir, { recursive: true });
});
