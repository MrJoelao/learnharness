import React from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { BranchMarker } from "../components/branch-marker.tsx";

Object.assign(globalThis, { React });

const origin = { chatId: "c 1", messageId: "m1", title: "Limits", preview: "What is a limit?" };

test("the marker names the origin, shows the forked turn and links back", () => {
	const html = renderToStaticMarkup(<BranchMarker origin={origin} sourceAvailable />);
	assert.match(html, /role="note"/);
	assert.match(html, /Limits/);
	assert.match(html, /What is a limit\?/);
	assert.match(html, /href="\/chat\/c%201"[^>]*>Back to original/);
});

test("without the source the marker stays and the link goes", () => {
	const html = renderToStaticMarkup(<BranchMarker origin={origin} sourceAvailable={false} />);
	assert.match(html, /Branched from/);
	assert.doesNotMatch(html, /Back to original/);
});
