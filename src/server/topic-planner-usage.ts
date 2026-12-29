import fs from "node:fs";
import path from "node:path";
import type { Usage } from "@earendil-works/pi-ai";
import { PATHS } from "../../config.ts";
import { datasetGeneration, tryEnterAdmittedWrite } from "../core/restore-gate.ts";

export function plannerUsageRecorder(
	model: { provider: string; id: string },
	operation: "plan" | "refine" | "course-outline",
	generation: number,
): (usage: Usage) => void {
	return ({ input, output, cacheRead, cacheWrite, totalTokens, cost }) => {
		if (datasetGeneration() !== generation) return;
		const release = tryEnterAdmittedWrite();
		if (!release) return;
		try {
			const row = {
				timestamp: new Date().toISOString(),
				model: { provider: model.provider, id: model.id },
				operation,
				usage: { input, output, cacheRead, cacheWrite, totalTokens, cost },
			};
			fs.mkdirSync(PATHS.data, { recursive: true });
			fs.appendFileSync(path.join(/* turbopackIgnore: true */ PATHS.data, "topic-planner-usage.jsonl"), `${JSON.stringify(row)}\n`, { mode: 0o600 });
		} catch {
			console.warn("[topic-planner] Could not record model usage.");
		} finally {
			release();
		}
	};
}
