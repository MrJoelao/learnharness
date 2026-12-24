import assert from "node:assert/strict";
import test from "node:test";
import { arrangeTools, DEFAULT_TOOL_LAYOUT, moveTool, type AvailableTool, type ToolLayout, type ToolSection } from "../src/core/index.ts";

/** P = Plan, S = Sources, N = Session Notes, D = Draw, C = a custom control. */
const tools = (ids: string): AvailableTool[] => ids.split(" ").map(id => ({ id, capsule: id !== "C" }));
const list = (ids: string) => ids ? ids.split(" ") : [];
const layout = (capsule: string, panel = "", hidden = ""): ToolLayout => ({ capsule: list(capsule), panel: list(panel), hidden: list(hidden) });
const move = (from: ToolLayout, available: string, id: string, section: ToolSection, before?: string) => moveTool(from, tools(available), id, { section, before });

test("showing files a never-seen tool at the end of the panel", () => {
	assert.deepEqual(arrangeTools(tools("P S N D"), layout("P S N")), layout("P S N", "D"));
});

test("a tool moves before another into a full capsule, pushing the third out", () => {
	assert.deepEqual(move(layout("P S N", "D"), "P S N D", "D", "capsule", "P"), layout("D P S", "N"));
});

test("a tool dropped at the end of a full capsule takes the third place", () => {
	assert.deepEqual(move(layout("P S N", "D"), "P S N D", "D", "capsule"), layout("P S D", "N"));
});

test("hiding a tool leaves its place empty", () => {
	assert.deepEqual(move(layout("P S N", "D"), "P S N D", "P", "hidden"), layout("S N", "D", "P"));
});

test("an unavailable tool does not count against the capsule", () => {
	const next = move(layout("P S N", "D"), "S N D", "D", "capsule");
	assert.deepEqual(next, layout("P S N D"));
	assert.deepEqual(arrangeTools(tools("S N D"), next), layout("S N D"));
});

test("showing moves a fourth capsule tool to the head of the panel without saving that", () => {
	const saved = layout("P S N D");
	assert.deepEqual(arrangeTools(tools("P S N D"), saved), layout("P S N", "D"));
	assert.deepEqual(saved, layout("P S N D"));
});

test("moving with plugins off keeps their places", () => {
	const next = move(layout("P S N", "D"), "P S", "S", "capsule", "P");
	assert.deepEqual(next, layout("S P N", "D"));
	assert.deepEqual(arrangeTools(tools("P S"), next), layout("S P"));
});

test("a custom control cannot enter the capsule", () => {
	const saved = layout("P S N", "C D");
	assert.deepEqual(move(saved, "P S N C D", "C", "capsule"), saved);
	assert.deepEqual(arrangeTools(tools("P C"), layout("C P")), layout("P", "C"));
});

test("moving a tool before the one that follows it changes nothing", () => {
	assert.deepEqual(move(layout("P S N", "D"), "P S N D", "S", "capsule", "N"), layout("P S N", "D"));
});

test("a plugin switched off and on again comes back where it was", () => {
	const saved = move(layout("P S D", "N"), "P S N D", "D", "capsule", "P");
	const without = move(saved, "P S N", "S", "panel");
	assert.deepEqual(without, layout("D P", "N S"));
	assert.deepEqual(arrangeTools(tools("P S N"), without), layout("P", "N S"));
	assert.deepEqual(arrangeTools(tools("P S N D"), without), layout("D P", "N S"));
});

test("duplicates keep their first place", () => {
	assert.deepEqual(arrangeTools(tools("P S N"), layout("P P S", "S N N", "P N")), layout("P S", "N"));
	assert.deepEqual(move(layout("P S", "S P"), "P S", "S", "panel"), layout("P", "S"));
});

test("a missing or foreign `before` appends; `before` itself or an unknown id changes nothing", () => {
	const saved = layout("P S", "N D");
	assert.deepEqual(move(saved, "P S N D", "D", "panel"), layout("P S", "N D"));
	assert.deepEqual(move(saved, "P S N D", "N", "panel", "gone"), layout("P S", "D N"));
	assert.deepEqual(move(saved, "P S N D", "N", "panel", "P"), layout("P S", "D N"));
	assert.equal(move(saved, "P S N D", "N", "panel", "N"), saved);
	assert.equal(move(saved, "P S", "N", "capsule"), saved);
});

test("the default capsule holds Plan, Sources and Session Notes", () => {
	const available: AvailableTool[] = ["core:plan", "core:sources", "action:x/y", "action:session-notes/open-notes"].map(id => ({ id, capsule: true }));
	assert.deepEqual(arrangeTools(available, DEFAULT_TOOL_LAYOUT), {
		capsule: ["core:plan", "core:sources", "action:session-notes/open-notes"], panel: ["action:x/y"], hidden: [],
	});
});
