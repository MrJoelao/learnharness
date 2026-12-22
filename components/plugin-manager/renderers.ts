import type { PluginCodeBlockRenderer, PluginFrontendContext, PluginToolRenderer } from "@/src/core";
import type { ModeRendererRegistration, PluginRendererRegistration } from "../plugin-manager.ts";
import type { Lifecycle } from "./lifecycle.ts";
import { bindPluginContentScope } from "../plugin-content-scope.ts";
import type { ActivationOwner } from "./owner.ts";
import { hasBackendMode, invalidPresentation, modeRendererIdentityValid, problemRendererError, questionRendererError, rendererKeyError } from "./validation.ts";

const noop = () => {};

export function rejectRenderer(owner: ActivationOwner, life: Lifecycle, text: string): never {
	const error = new Error(text);
	owner.report(life, error);
	throw error;
}

export function registerRenderer<T extends PluginCodeBlockRenderer | PluginToolRenderer>(
	owner: ActivationOwner, life: Lifecycle, map: Map<string, PluginRendererRegistration<T>>, renderer: T, kind: "language" | "toolName",
) {
	if (!owner.current(life)) return noop;
	const reject = (text: string) => rejectRenderer(owner, life, text);
	const keyed = rendererKeyError(renderer, kind);
	if ("error" in keyed) reject(keyed.error);
	const { key } = keyed as { key: string };
	const reserved = kind === "language" ? owner.host.reservedCodeBlockLanguages : owner.host.reservedToolNames;
	if (reserved?.includes(key)) reject(`Plugin renderer ${kind} is reserved by the host: ${key}`);
	const existing = kind === "language" ? owner.getCodeBlock(key) : owner.getToolRenderer(key);
	if (existing) reject(`Duplicate plugin renderer ${kind}: ${key}`);
	// Snapshot the key/callback without losing class-method receivers.
	const presentation = kind === "toolName" ? (renderer as PluginToolRenderer).backgroundPresentation : undefined;
	if (invalidPresentation(presentation)) reject("Invalid plugin worker result presentation");
	const ownedRenderer = Object.freeze({ [kind]: key, mount: renderer.mount.bind(renderer), ...(presentation ? { backgroundPresentation: presentation } : {}) }) as unknown as T;
	const registration: PluginRendererRegistration<T> = Object.freeze({ pluginId: life.id, renderer: ownedRenderer });
	const mounts = owner.rendererMountsFor(registration);
	map.set(key, registration); owner.publish();
	let registered = true;
	return () => {
		if (!registered) return;
		registered = false;
		if (map.get(key) === registration) map.delete(key);
		for (const off of [...mounts]) off();
		owner.publish();
	};
}

export function registerModeRenderer(owner: ActivationOwner, life: Lifecycle, pluginId: string, modeId: string, renderer: Parameters<PluginFrontendContext["registerModeRenderer"]>[2]) {
	if (!owner.current(life)) return noop;
	const reject = (text: string) => rejectRenderer(owner, life, text);
	if (!modeRendererIdentityValid(pluginId, life.id, modeId, renderer)) reject("Invalid workspace mode renderer identity or mount");
	if (!hasBackendMode(owner.backendModes(), pluginId, modeId)) reject(`Mode renderer has no active backend declaration: ${pluginId}/${modeId}`);
	if (life.modeRenderers.has(modeId)) reject(`Duplicate mode renderer: ${modeId}`);
	const owned = Object.freeze({ mount: renderer.mount.bind(renderer) });
	const registration: ModeRendererRegistration = Object.freeze({ pluginId, modeId, renderer: owned });
	const mounts = owner.rendererMountsFor(registration);
	life.modeRenderers.set(modeId, registration); owner.publish();
	return () => {
		if (life.modeRenderers.get(modeId) !== registration) return;
		life.modeRenderers.delete(modeId);
		for (const off of [...mounts]) off();
		owner.publish();
	};
}

/** An editor's overlays expire with its own mount and its plugin's activation. */
function ownedEditorMount<Props extends { signal: AbortSignal }, Result>(life: Lifecycle, mount: (container: HTMLElement, props: Props) => Result) {
	return (container: HTMLElement, props: Props): Result => {
		const unbind = bindPluginContentScope(container, props.signal, life.controller.signal, false);
		props.signal.addEventListener("abort", unbind, { once: true });
		return mount(container, props);
	};
}

export function registerQuestionRenderer(owner: ActivationOwner, life: Lifecycle, renderer: Parameters<PluginFrontendContext["registerQuestionRenderer"]>[0]) {
	if (!owner.current(life)) return noop;
	const error = questionRendererError(renderer);
	if (error) rejectRenderer(owner, life, error);
	if (life.questionRenderers.has(renderer.id)) rejectRenderer(owner, life, `Duplicate question renderer: ${renderer.id}`);
	const legacy = { id: renderer.id, supportedContractVersions: Object.freeze([...renderer.supportedContractVersions]) as unknown as number[], mountAnswerEditor: ownedEditorMount(life, renderer.mountAnswerEditor.bind(renderer)), ...(renderer.mountQuestion ? { mountQuestion: renderer.mountQuestion.bind(renderer) } : {}), ...(renderer.mountAnswered ? { mountAnswered: renderer.mountAnswered.bind(renderer) } : {}) };
	const { format, failure } = bindBadgeFormatter(renderer, () => renderer.formatGradingBadge, "formatGradingBadge");
	const owned = Object.freeze({ ...legacy, ...(format ? { formatGradingBadge: format } : {}) });
	return owner.registerSavedRenderer(life, life.questionRenderers, owned, failure);
}

export function registerProblemRenderer(owner: ActivationOwner, life: Lifecycle, renderer: Parameters<PluginFrontendContext["registerProblemRenderer"]>[0]) {
	if (!owner.current(life)) return noop;
	const error = problemRendererError(renderer);
	if (error) rejectRenderer(owner, life, error);
	if (life.problemRenderers.has(renderer.id)) rejectRenderer(owner, life, `Duplicate problem renderer: ${renderer.id}`);
	const legacy = { id: renderer.id, supportedContractVersions: Object.freeze([...renderer.supportedContractVersions]) as unknown as number[], mountSubmissionEditor: ownedEditorMount(life, renderer.mountSubmissionEditor.bind(renderer)), ...(renderer.mountSubmitted ? { mountSubmitted: renderer.mountSubmitted.bind(renderer) } : {}) };
	const { format, failure } = bindBadgeFormatter(renderer, () => renderer.formatProcessingBadge, "formatProcessingBadge");
	const owned = Object.freeze({ ...legacy, ...(format ? { formatProcessingBadge: format } : {}) });
	return owner.registerSavedRenderer(life, life.problemRenderers, owned, failure);
}

export function bindBadgeFormatter<T extends (...args: never[]) => unknown>(renderer: object, read: () => T | undefined, name: string): { format?: T; failure?: { error: unknown } } {
	try {
		const format = read();
		if (format === undefined) return {};
		if (typeof format !== "function") throw new TypeError(`${name} must be a function`);
		const bound = format.bind(renderer) as T;
		if (typeof bound !== "function") throw new TypeError(`${name} could not be bound`);
		return { format: bound };
	} catch (error) { return { failure: { error } }; }
}

