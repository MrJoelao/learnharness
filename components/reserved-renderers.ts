import { QUESTION_TOOLS } from "@/src/core";

/** The Markdown dispatch uses this same exclusive built-in language. */
export const BUILTIN_MERMAID_LANGUAGE = "mermaid";

/** Keys owned by `artifactRenderers` in `components/artifacts/index.ts`.
 * Kept in this zero-UI module so `PluginsProvider` in `app/layout.tsx` never
 * pulls `chat.tsx`, `streamdown`, `katex`, or `mermaid-render` onto non-chat routes. */
export const ARTIFACT_RENDERER_NAMES = [
	"research",
	"pdf",
	"demo",
	"visual",
	"visual_explanation",
	"show_image",
	"probe_done",
	"read",
	"ls",
	"find",
	"grep",
	"problem",
	"conclude",
	"list_sessions",
	"list_propositions",
] as const;

/** Only actual exclusive presentation claims: not every backend/internal tool. */
export function reservedToolRendererNames(): string[] {
	return [...new Set([...ARTIFACT_RENDERER_NAMES, ...QUESTION_TOOLS, "plan_init"])];
}
