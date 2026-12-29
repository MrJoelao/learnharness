import { after, before } from "node:test";
import { scaled } from "./harness.ts";
import { startSharedDemo, stopSharedDemo } from "./shared-demo.ts";

before(startSharedDemo, { timeout: scaled(540_000) });
after(stopSharedDemo);

if (process.env.LH_E2E_DEMO_REVERSE === "1") {
	await import("./keyboard.e2e.ts");
	await import("./flows.e2e.ts");
} else {
	await import("./flows.e2e.ts");
	await import("./keyboard.e2e.ts");
}

await import("./documents.e2e.ts");
