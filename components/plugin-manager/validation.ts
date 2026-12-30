import type {
	PluginAction, PluginActionPlacement, PluginCodeBlockRenderer, PluginDashboardCard, PluginDashboardCardSize, PluginModeMetadata, PluginRegisteredPageWindow, PluginRegisteredSidePanel, PluginSelectionAction,
	PluginToolRenderer, PluginTopBarItem, PluginView,
} from "@/src/core";

const ROUTE_SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RENDERER_ID = /^[A-Za-z0-9_-]{1,128}$/;
const SESSION_KINDS = ["teaching", "practice"];

export function isRouteSafeId(value: unknown): value is string {
	return typeof value === "string" && ROUTE_SAFE_ID.test(value);
}
const isNonblank = (value: unknown): value is string => typeof value === "string" && !!value.trim();
const invalidSessions = (sessions: unknown) => !Array.isArray(sessions) || sessions.some(kind => !SESSION_KINDS.includes(kind));
const invalidViews = (views: unknown) => !Array.isArray(views) || views.some(id => typeof id !== "string" || !id);

export function validateRegistration(item: PluginView | PluginAction, callback: "mount" | "run"): void {
	if (!item || !isRouteSafeId(item.id)) {
		throw new Error("Plugin registration id must be a route-safe string of 1–128 characters, starting with a letter or number");
	}
	if (!isNonblank(item.name)) throw new Error("Plugin registration name must be a nonempty string");
	const handler = callback === "mount" ? (item as PluginView).mount : (item as PluginAction).run;
	if (typeof handler !== "function") throw new Error(`Plugin registration ${callback} must be a function`);
	if (callback === "run") {
		const action = item as PluginAction;
		if (action.icon !== undefined && typeof action.icon !== "string") throw new Error("Plugin action icon must be SVG markup");
		if (action.disabled !== undefined && typeof action.disabled !== "boolean" && typeof action.disabled !== "function") throw new Error("Plugin action disabled must be boolean or a predicate");
	}
}

type RendererKind = "language" | "toolName";

export function rendererKeyError(renderer: PluginCodeBlockRenderer | PluginToolRenderer, kind: RendererKind): { key: string } | { error: string } {
	const key = renderer && (kind === "language" ? (renderer as PluginCodeBlockRenderer).language : (renderer as PluginToolRenderer).toolName);
	if (!isNonblank(key)) return { error: `Plugin renderer ${kind} must be a nonempty string` };
	if (typeof renderer.mount !== "function") return { error: "Plugin renderer mount must be a function" };
	return { key };
}

export function invalidPresentation(presentation: unknown): boolean {
	return presentation !== undefined && !["collapsed", "card", "plain"].includes(presentation as string);
}

export function modeRendererIdentityValid(pluginId: string, lifeId: string, modeId: unknown, renderer: { mount?: unknown } | undefined): boolean {
	return pluginId === lifeId && isRouteSafeId(modeId) && !!renderer && typeof renderer.mount === "function";
}

export function hasBackendMode(modes: readonly PluginModeMetadata[], pluginId: string, modeId: string): boolean {
	return modes.some(mode => mode.pluginId === pluginId && mode.id === modeId);
}

export function isValidSidePanel(panel: PluginRegisteredSidePanel): boolean {
	return !!panel && isRouteSafeId(panel.id) && isNonblank(panel.title) && typeof panel.mount === "function";
}

export function validatePageWindow(window: PluginRegisteredPageWindow): void {
	const invalid = "Invalid plugin page window registration";
	if (!window || typeof window !== "object") throw new Error(invalid);
	const { id, title, presentation = "floating", background, dockable = false, mount } = window;
	if (!isRouteSafeId(id)) throw new Error("Plugin page window needs a stable route-safe id");
	if (!isNonblank(title) || typeof mount !== "function" || !["floating", "surface"].includes(presentation) || typeof dockable !== "boolean") throw new Error(invalid);
	if (background !== undefined && !["dimmed", "opaque"].includes(background)) throw new Error("Invalid plugin page window background");
}

export function validatePlacement(placement: PluginActionPlacement, actions: ReadonlyMap<string, unknown>): void {
	if (!placement || !isRouteSafeId(placement.id)) throw new Error("Plugin placement id must be a route-safe string");
	if (!actions.has(placement.actionId)) throw new Error("Plugin placement must reference a registered action");
	if (!["top-bar", "sidebar", "graph"].includes(placement.location)) throw new Error("Unknown plugin action placement");
	if (placement.location !== "top-bar") return;
	if (placement.iconOnly !== undefined && typeof placement.iconOnly !== "boolean") throw new Error("Plugin top-bar placement iconOnly must be a boolean");
	if (placement.sessions !== undefined && invalidSessions(placement.sessions)) throw new Error("Invalid plugin top-bar session targets");
	if (placement.views !== undefined && invalidViews(placement.views)) throw new Error("Invalid plugin top-bar view targets");
	if (!placement.sessions?.length && !placement.views?.length) throw new Error("Plugin top-bar placement requires explicit session or view targets");
}

const validWidth = (width: number) => Number.isFinite(width) && width > 0 && width <= 192;

const hasMountAndWidth = (item: PluginTopBarItem) => typeof item.mount === "function" && validWidth(item.width);

export function validateTopBarItem(item: PluginTopBarItem): void {
	if (!item || !isRouteSafeId(item.id) || !isNonblank(item.label) || !hasMountAndWidth(item)) {
		throw new Error("Invalid top-bar item: requires a route-safe ID, nonblank label, mount function and width in (0, 192]");
	}
	if (item.sessions !== undefined && invalidSessions(item.sessions) ||
		item.views !== undefined && invalidViews(item.views) ||
		!item.sessions?.length && !item.views?.length) throw new Error("Top-bar item requires explicit session or own view targets");
}

const DASHBOARD_CARD_SIZES: readonly PluginDashboardCardSize[] = ["compact", "medium", "wide", "full"];
const isDashboardCardSize = (value: unknown): value is PluginDashboardCardSize =>
	typeof value === "string" && (DASHBOARD_CARD_SIZES as readonly string[]).includes(value);

export function validateDashboardCard(card: PluginDashboardCard): void {
	if (!card || !isRouteSafeId(card.id) || !isNonblank(card.title) || typeof card.mount !== "function") {
		throw new Error("Invalid dashboard card: requires a route-safe ID, nonblank title and mount function");
	}
	if (card.description !== undefined && typeof card.description !== "string") {
		throw new Error("Dashboard card description must be a string");
	}
	if (card.icon !== undefined && typeof card.icon !== "string") {
		throw new Error("Dashboard card icon must be a string");
	}
	if (card.defaultSize !== undefined && !isDashboardCardSize(card.defaultSize)) {
		throw new Error("Invalid dashboard card defaultSize");
	}
	if (card.allowedSizes !== undefined) {
		if (!Array.isArray(card.allowedSizes) || !card.allowedSizes.length || card.allowedSizes.some(size => !isDashboardCardSize(size))) {
			throw new Error("Invalid dashboard card allowedSizes");
		}
		if (card.defaultSize !== undefined && !card.allowedSizes.includes(card.defaultSize)) {
			throw new Error("Dashboard card defaultSize must be included in allowedSizes");
		}
	}
}

interface ContractRenderer {
	readonly id: string;
	readonly supportedContractVersions: readonly number[];
}

function contractRendererError(renderer: ContractRenderer, label: "question" | "problem"): string | undefined {
	if (!renderer || typeof renderer.id !== "string" || !RENDERER_ID.test(renderer.id)) return `Invalid ${label} renderer id`;
	const versions = renderer.supportedContractVersions;
	if (!Array.isArray(versions) || !versions.length || versions.some(v => !Number.isSafeInteger(v) || v < 1) || new Set(versions).size !== versions.length) return `Invalid ${label} renderer contract versions`;
	return undefined;
}

const optionalFunction = (value: unknown) => value === undefined || typeof value === "function";

export function questionRendererError(renderer: import("@/src/core").PluginQuestionRenderer): string | undefined {
	const error = contractRendererError(renderer, "question");
	if (error) return error;
	if (typeof renderer.mountAnswerEditor !== "function" || !optionalFunction(renderer.mountQuestion) || !optionalFunction(renderer.mountAnswered)) return "Invalid question renderer mount";
	return undefined;
}

export function problemRendererError(renderer: import("@/src/core").PluginProblemRenderer): string | undefined {
	const error = contractRendererError(renderer, "problem");
	if (error) return error;
	if (typeof renderer.mountSubmissionEditor !== "function" || !optionalFunction(renderer.mountSubmitted)) return "Invalid problem renderer mount";
	return undefined;
}

export function validateSelectionAction(action: PluginSelectionAction): void {
	if (!action || !isRouteSafeId(action.id)) throw new Error("Plugin selection action id must be a route-safe string");
	if (!isNonblank(action.name)) throw new Error("Plugin selection action name must be a nonempty string");
	if (action.ariaLabel !== undefined && !isNonblank(action.ariaLabel)) throw new Error("Plugin selection action ariaLabel must be a nonempty string");
	if (action.icon !== undefined && typeof action.icon !== "string") throw new Error("Plugin selection action icon must be SVG markup");
	if (action.visible !== undefined && typeof action.visible !== "function") throw new Error("Plugin selection action visible must be a predicate");
	if (action.disabledLabel !== undefined && typeof action.disabledLabel !== "function") throw new Error("Plugin selection action disabledLabel must be a predicate");
	if (typeof action.run !== "function") throw new Error("Plugin selection action run must be a function");
}

const isModeDefinition = (item: unknown): boolean => {
	const mode = item as { pluginId?: unknown; id?: unknown } | null;
	return !!mode && typeof mode === "object" && isNonblank(mode.pluginId) && isNonblank(mode.id);
};

export function parseModesResponse(body: unknown): PluginModeMetadata[] {
	const modes = (body as { modes?: unknown } | null)?.modes;
	if (!body || typeof body !== "object" || !Array.isArray(modes)) throw new Error("Invalid modes response: expected modes array");
	if (!modes.every(isModeDefinition)) throw new Error("Invalid mode definition in modes response");
	return modes as PluginModeMetadata[];
}
