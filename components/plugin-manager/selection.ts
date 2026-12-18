import type { PluginSelection, PluginSelectionAction } from "@/src/core";

/** Invalid JS predicates can return rejected promises. Report the contract violation without leaking an unhandled rejection. */
function swallowRejection(value: unknown) { void Promise.resolve(value).catch(() => {}); }

export function readVisible(action: Readonly<PluginSelectionAction>, selection: PluginSelection): boolean {
	if (!action.visible) return true;
	const visible: unknown = action.visible(selection);
	if (typeof visible === "boolean") return visible;
	swallowRejection(visible);
	throw new Error("visible must return a boolean");
}

export function readDisabledReason(action: Readonly<PluginSelectionAction>, selection: PluginSelection): string | null {
	const reason: unknown = action.disabledLabel ? action.disabledLabel(selection) : null;
	if (reason === null || typeof reason === "string") return reason;
	swallowRejection(reason);
	throw new Error("disabledLabel must return a string or null");
}

export function frozenSelectionSnapshot(registrationSignal: AbortSignal, pageSelection: PluginSelection): PluginSelection {
	return Object.freeze({ text: pageSelection.text,
		source: Object.freeze({ kind: "message" as const, messageId: pageSelection.source.messageId }),
		selector: Object.freeze({ start: pageSelection.selector.start, end: pageSelection.selector.end, prefix: pageSelection.selector.prefix, suffix: pageSelection.selector.suffix }),
		sessionId: pageSelection.sessionId, kind: pageSelection.kind, surfaceTarget: pageSelection.surfaceTarget,
		signal: AbortSignal.any([registrationSignal, pageSelection.signal]),
	});
}
