import type { PluginInferenceOptions } from "../core/plugins.ts";
import type { PluginWorkerStartOptions } from "../core/plugin-workers.ts";
import { validatePluginInferenceOptions } from "../core/plugin-validation.ts";

export function id(value: string, label: string): void {
	if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new Error(`Invalid ${label}`);
}

export function json(value: unknown): unknown {
	if (value === null || typeof value === "string" || typeof value === "boolean") return value;
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (Array.isArray(value)) return Array.from(value, json);
	if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
		return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, json(v)]));
	}
	throw new Error("Task input/result must be finite JSON data");
}

export const canonical = (value: unknown): string => JSON.stringify(value, (_k, v) => v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : v);

const THINKING_LEVELS: readonly string[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const nonBlank = (v: unknown) => typeof v === "string" && v.trim().length > 0;
const optionalCount = (v: number | undefined) => v === undefined || (Number.isSafeInteger(v) && v >= 1);

/** First failing requirement wins; order is the error precedence. */
const REQUIREMENTS: ReadonlyArray<readonly [string, (v: PluginWorkerStartOptions) => boolean]> = [
	["Invalid worker requestId", v => typeof v?.requestId === "string" && v.requestId.length > 0],
	["Explicit worker prompt required", v => typeof v.prompt === "string"],
	["Invalid worker maxTurns", v => optionalCount(v.maxTurns)],
	["Invalid worker timeoutMs", v => optionalCount(v.timeoutMs)],
	["Invalid worker purpose", v => v.purpose === "user" || v.purpose === "background"],
	["Explicit worker model required", v => nonBlank(v.model?.provider) && nonBlank(v.model.id)],
	["Invalid worker thinkingLevel", v => v.model.thinkingLevel === undefined || THINKING_LEVELS.includes(v.model.thinkingLevel)],
];

export function acceptedOptions(value: PluginWorkerStartOptions): PluginWorkerStartOptions {
	const failed = REQUIREMENTS.find(([, ok]) => !ok(value));
	if (failed) throw new Error(failed[0]);
	const options: PluginInferenceOptions = JSON.parse(JSON.stringify(validatePluginInferenceOptions(value.options)));
	const { provider, id: modelId, thinkingLevel } = value.model;
	return {
		requestId: value.requestId, input: json(value.input), prompt: value.prompt,
		model: { provider, id: modelId, ...(thinkingLevel === undefined ? {} : { thinkingLevel }) }, purpose: value.purpose,
		...(value.maxTurns === undefined ? {} : { maxTurns: value.maxTurns }),
		...(Object.keys(options).length ? { options } : {}), ...(value.timeoutMs === undefined ? {} : { timeoutMs: value.timeoutMs }),
	};
}
