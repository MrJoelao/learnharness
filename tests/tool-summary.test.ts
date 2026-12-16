import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { toolSummary } from "../components/artifacts/tool-summary.ts";

describe("toolSummary", () => {
	it("summarizes grep matches by count and distinct files", () => {
		const out = "a/x.ts:3: foo\na/x.ts:9: foo\nb/y.ts:1: foo";
		assert.equal(toolSummary("grep", { pattern: "foo" }, out), "3 matches in 2 files");
		assert.equal(toolSummary("grep", {}, "a.ts:1: x"), "1 match in 1 file");
		assert.equal(toolSummary("grep", {}, "No matches found"), "no matches");
	});

	it("summarizes read with path and line count, ignoring attachment notes", () => {
		assert.equal(toolSummary("read", { path: "src/x.ts" }, "a\nb\nc"), "read src/x.ts (3 lines)");
		assert.equal(toolSummary("read", { path: "p.png" }, "one\n[1 image attached to the model]"), "read p.png (1 line)");
	});

	it("summarizes ls and find", () => {
		assert.equal(toolSummary("ls", { path: "src" }, "a\nb/\n"), "src (2 entries)");
		assert.equal(toolSummary("ls", {}, "root"), "~ (1 entry)");
		assert.equal(toolSummary("find", {}, "a.ts\nb.ts"), "2 files found");
		assert.equal(toolSummary("find", {}, "No files found"), "no files found");
	});

	it("returns null without output or for unknown tools", () => {
		assert.equal(toolSummary("read", { path: "x" }, null), null);
		assert.equal(toolSummary("list_propositions", {}, "x"), null);
	});
});
