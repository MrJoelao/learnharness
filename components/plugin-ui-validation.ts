import type { PluginButtonProps, PluginPopoverProps, PluginSidePanelProps, PluginSurfaceProps } from "@/src/core";

function ensure(ok: boolean, message: string): asserts ok {
	if (!ok) throw new TypeError(message);
}

const COLOR_STATES = new Set(["hover", "active", "focusVisible", "disabled"]);
const COLOR_SLOTS = new Set(["background", "text", "border"]);
type ColorLevel = "root" | "state" | "focus";

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (!value || typeof value !== "object") return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

function slotKind(key: string, level: ColorLevel) {
	if (level === "root" && COLOR_STATES.has(key)) return "state";
	return COLOR_SLOTS.has(key) || (level === "focus" && key === "ring") ? "color" : null;
}

function validateColorObject(value: unknown, path: string, level: ColorLevel) {
	ensure(isPlainObject(value), `${path} must be a color object.`);
	for (const key of Reflect.ownKeys(value)) {
		ensure(typeof key === "string", `${path} has an unsupported color slot.`);
		const kind = slotKind(key, level);
		ensure(kind !== null, `${path}.${key} is not a supported color slot.`);
		const slot = value[key];
		if (slot === undefined) continue;
		if (kind === "state") validateColorObject(slot, `${path}.${key}`, key === "focusVisible" ? "focus" : "state");
		else ensure(typeof slot === "string" && !!slot.trim() && !!globalThis.CSS?.supports("color", slot), `${path}.${key} must be a valid CSS color.`);
	}
}

export function validateButton({ icon, iconOnly, label, colors }: PluginButtonProps) {
	ensure(icon === undefined || typeof icon === "string", "Button icon must be SVG markup.");
	ensure(iconOnly === undefined || typeof iconOnly === "boolean", "Button iconOnly must be a boolean.");
	ensure(!iconOnly || (!!icon?.trim() && typeof label === "string" && !!label.trim()), "Icon-only buttons require a nonblank label and icon.");
	if (colors !== undefined) validateColorObject(colors, "Button colors", "root");
}

export function validateSurfaceBackground({ background }: PluginSurfaceProps) {
	ensure(background === undefined || background === "dimmed" || background === "opaque", 'Surface background must be "dimmed" or "opaque".');
}

export function validatePopover({ title, content, preferredSide, align, onClose }: PluginPopoverProps) {
	ensure(typeof title === "string" && !!title.trim(), "Popover title must be nonblank.");
	ensure(typeof content === "function" || content?.nodeType === 1, "Popover content must be an HTMLElement or mount callback.");
	ensure(preferredSide === undefined || preferredSide === "up" || preferredSide === "down", 'Popover preferred side must be "up" or "down".');
	ensure(align === undefined || align === "left" || align === "right", 'Popover alignment must be "left" or "right".');
	ensure(onClose === undefined || typeof onClose === "function", "Popover onClose must be a callback.");
}

export function validateSidePanel({ title }: PluginSidePanelProps) {
	ensure(typeof title === "string" && !!title.trim(), "Side panel title must be nonblank.");
}
