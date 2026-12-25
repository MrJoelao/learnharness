/**
 * Slim server boot barrel for app/layout.tsx and app/page.tsx.
 * Avoids importing the full @/src/server barrel (pi-ai, chokidar, googleapis,
 * plugin-host, stores side-effects) on the critical path to first GET / SSR.
 */
import type { ChatSettings } from "../core/contracts/chat.ts";
import type { ModelsSettings } from "../core/settings.ts";
import { readSettings } from "../store/settings.ts";

export { readThemeBoot, type ThemeBoot } from "./theme-boot.ts";

export function readSettingsRecord() {
	return readSettings();
}

/** First-paint picker display without eagerly loading the full pi-ai catalog.
 *  The client model picker hydrates full thinking levels from /api/models. */
export function firstComposerModelBoot(models: ModelsSettings | undefined, session?: ChatSettings) {
	const model = session?.model ?? models?.strong?.model;
	const thinkingLevel = session?.thinkingLevel ?? models?.strong?.thinkingLevel;
	return { model, thinkingLevel, levels: undefined };
}
