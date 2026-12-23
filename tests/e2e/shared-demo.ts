import * as fs from "node:fs";
import * as path from "node:path";
import { startContext, type E2EContext } from "./harness.ts";

let shared: E2EContext | undefined;
let studySnapshot: string | undefined;

export async function startSharedDemo(): Promise<void> {
	shared = await startContext("demo");
	studySnapshot = path.join(shared.scratch, "study-snapshot");
	fs.cpSync(path.join(shared.dataDir, "study"), studySnapshot, { recursive: true });
}

export async function stopSharedDemo(): Promise<void> {
	await shared?.stop();
	shared = undefined;
}

export async function startDemoSuite(): Promise<E2EContext> {
	if (!shared || !studySnapshot) return startContext("demo");
	const ctx = shared;
	const snapshot = studySnapshot;
	const browserContext = await ctx.browser.createBrowserContext();
	return {
		...ctx,
		browserContext,
		readOnlyExceptStudy: true,
		stop: async () => {
			await browserContext.close();
			const studyDir = path.join(ctx.dataDir, "study");
			fs.rmSync(studyDir, { recursive: true, force: true });
			fs.cpSync(snapshot, studyDir, { recursive: true });
		},
	};
}
