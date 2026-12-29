import assert from "node:assert/strict";
import test from "node:test";
import { classifyChange } from "../scripts/ci/plan.mjs";
import { selectTests } from "../scripts/lib/select-tests.mjs";

type Decision = { kind: "none" | "selected" | "full"; tests: string[]; reason: string };
type Ctx = { allTests: string[]; exists: (f: string) => boolean; hasIndex: (d: string) => boolean; baseKnown?: boolean };
const select = selectTests as (changed: string[], ctx: Ctx) => Decision;

const ctx: Ctx = {
	allTests: ["tests/sidebar.test.ts", "tests/sidebar-state.test.ts", "tests/plugin-host.test.ts", "tests/verify.test.ts"],
	exists: () => true,
	hasIndex: (d) => d === "src/server/plugin-host",
};

test("nothing changed or only docs: none", () => {
	assert.equal(select([], ctx).kind, "none");
	assert.equal(select(["CHANGELOG.md", "docs/ci.md", "tests/e2e/flows.e2e.ts"], ctx).kind, "none");
});

test("documentation read at runtime selects the full suite, and agrees with the CI docs-only denylist", () => {
	const runtimeDocs = [
		"README.md", "AGENTS.md", "DESIGN.md", "components/AGENTS.md", "electron/AGENTS.md", "CLAUDE.md", "THIRD-PARTY.md", "skills/learnharness-plugins/SKILL.md", "src/agent/system-prompt.md", "docs/plugin-authoring.md",
		"docs/plugin-api/README.md", "docs/dialog-overlay-contract.md", "docs/pill-buttons.md", "docs/compaction-accounting.md",
		"docs/parakeet-model.md", "docs/agent-tooling.md", "docs/licenses/onnxruntime.txt",
	];
	for (const file of runtimeDocs) {
		assert.equal(select([file], ctx).kind, "full", file);
		assert.equal(classifyChange([file]), "code", file);
	}
	assert.equal(select(["docs/ci.md"], ctx).kind, "none");
	assert.equal(classifyChange(["docs/ci.md"]), "docs");
});

test("moving a runtime doc out of the runtime set still selects the full suite", () => {
	// Working-tree renames arrive as their source plus destination (--no-renames), so the source path is checked too.
	assert.equal(select(["src/agent/system-prompt.md", "docs/x.md"], ctx).kind, "full");
});

test("sources with matching tests select those tests", () => {
	const d = select(["src/core/sidebar.ts", "src/server/plugin-host/loader.ts"], ctx);
	assert.equal(d.kind, "selected");
	assert.deepEqual(d.tests, ["tests/plugin-host.test.ts", "tests/sidebar-state.test.ts", "tests/sidebar.test.ts"]);
});

test("a changed test file selects itself; a deleted one selects nothing", () => {
	assert.deepEqual(select(["tests/verify.test.ts"], ctx).tests, ["tests/verify.test.ts"]);
	assert.equal(select(["tests/verify.test.ts"], { ...ctx, exists: () => false }).kind, "none");
});

test("one unmatched source among matched ones falls back to the full suite", () => {
	const d = select(["src/core/sidebar.ts", "src/core/orphan.ts"], ctx);
	assert.equal(d.kind, "full");
	assert.match(d.reason, /orphan\.ts/);
});

test("shared infrastructure falls back to the full suite", () => {
	for (const file of ["package.json", "package-lock.json", "tsconfig.json", "scripts/lib/base-ref.mjs", "scripts/run-tests.mjs", "src/core/lib/x.ts", "src/core/index.ts", "tests/helpers/fixture.ts", ".github/workflows/ci.yml"]) {
		assert.equal(select(["src/core/sidebar.ts", file], ctx).kind, "full", file);
	}
});

test("an unknown comparison base falls back to the full suite", () => {
	assert.equal(select(["src/core/sidebar.ts"], { ...ctx, baseKnown: false }).kind, "full");
});

test("app stylesheets select their mapped tests instead of the full suite", () => {
	const cssCtx: Ctx = {
		allTests: [
			...ctx.allTests,
			"tests/themes.test.ts",
			"tests/code-ligatures.test.tsx",
			"tests/md-nobreak.test.tsx",
			"tests/render-md-blocks.test.tsx",
		],
		exists: () => true,
		hasIndex: () => false,
	};
	assert.deepEqual(select(["app/hallmark.css"], cssCtx).tests, ["tests/themes.test.ts"]);
	assert.deepEqual(select(["app/brutalist.css", "app/glass.css"], cssCtx).tests, ["tests/themes.test.ts"]);
	const globals = select(["app/globals.css"], cssCtx);
	assert.equal(globals.kind, "selected");
	assert.deepEqual(globals.tests, [
		"tests/code-ligatures.test.tsx",
		"tests/md-nobreak.test.tsx",
		"tests/render-md-blocks.test.tsx",
		"tests/themes.test.ts",
	]);
	assert.equal(select(["app/hallmark.css"], ctx).kind, "full");
});
