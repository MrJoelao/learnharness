import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { toolSummary } from "../components/artifacts/tool-summary.ts";

describe("toolSummary", () => {
	it("summarizes grep matches by count and distinct files", () => {
		const out = "a/x.ts:3: foo\na/x.ts:9: foo\nb/y.ts:1: foo";
		assert.equal(toolSummary("grep", out), "3 matches in 2 files");
		assert.equal(toolSummary("grep", "a.ts:1: x"), "1 match in 1 file");
		assert.equal(toolSummary("grep", "No matches found"), "no matches");
	});

	it("summarizes read by line count, ignoring attachment notes", () => {
		assert.equal(toolSummary("read", "a\nb\nc"), "3 lines");
		assert.equal(toolSummary("read", "one\n[1 image attached to the model]"), "1 line");
	});

	it("summarizes ls and find", () => {
		assert.equal(toolSummary("ls", "a\nb/\n"), "2 entries");
		assert.equal(toolSummary("ls", "root"), "1 entry");
		assert.equal(toolSummary("find", "a.ts\nb.ts"), "2 files found");
		assert.equal(toolSummary("find", "No files found"), "no files found");
	});

	it("reports an empty directory as zero entries and incomplete searches as incomplete", () => {
		assert.equal(toolSummary("ls", "Directory is empty"), "0 entries");
		const timeout = "Search timed out after 10s with no matches yet. Narrow the search to a subdirectory.";
		assert.equal(toolSummary("grep", timeout), "search incomplete");
		assert.equal(toolSummary("find", timeout), "search incomplete");
		assert.equal(toolSummary("grep", "Search aborted before any results."), "search incomplete");
		assert.equal(toolSummary("grep", "a.ts:1: x\n\n[search timed out after 10s — partial results, narrow the directory]"), "1 match in 1 file, search incomplete");
	});

	it("returns null without output or for unknown tools", () => {
		assert.equal(toolSummary("read", null), null);
		assert.equal(toolSummary("list_propositions", "x"), null);
	});
});
