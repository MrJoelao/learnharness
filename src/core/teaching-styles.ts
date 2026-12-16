/**
 * Teaching-style file grammar (pure, zero fs). A style file is
 *
 *   ---
 *   name: <text>
 *   description: <text>
 *   icon: <one of TEACHING_STYLE_ICONS>
 *   base: true            (optional; "true" or "false")
 *   requireQuestion: true (optional; "true" or "false")
 *   ---
 *   <optional markdown body>
 *
 * Frontmatter lines are `key: value`, split at the first colon; the value is
 * trimmed and taken literally (no quoting, no multi-line values). Unknown or
 * duplicate keys, a missing/empty name or description, and an unknown icon
 * are errors. Built-in styles (src/agent/prompts/styles/<id>/style.md) and
 * user styles share this format.
 */

export const TEACHING_STYLE_ICONS = [
	"BookOpen",
	"Brain",
	"Calculator",
	"Code",
	"FlaskConical",
	"GraduationCap",
	"Lightbulb",
	"Network",
	"Puzzle",
	"Target",
] as const;

export type TeachingStyleIcon = (typeof TEACHING_STYLE_ICONS)[number];

export interface TeachingStyleMeta {
	id: string;
	name: string;
	description: string;
	icon: TeachingStyleIcon;
	/** True: every teaching turn must end with a graded question. */
	requireQuestion: boolean;
}

/** A style with its composed prompt body. */
export interface ResolvedTeachingStyle extends TeachingStyleMeta {
	body: string;
}

/** One parsed style file: metadata, the base switch, and the trimmed body. */
export interface TeachingStyleFile {
	name: string;
	description: string;
	icon: TeachingStyleIcon;
	/** True: the shared base (system-prompt.md) composes before the body. */
	base: boolean;
	/** True: every teaching turn must end with a graded question. */
	requireQuestion: boolean;
	body: string;
}

export class TeachingStyleParseError extends Error {
	override name = "TeachingStyleParseError";
}

export const DEFAULT_STYLE_ID = "socratic";
export const IMPORTED_TEACHER_STYLE_ID = "user-imported-teacher";

export const STYLE_NAME_MAX_LENGTH = 100;
export const STYLE_DESCRIPTION_MAX_LENGTH = 1000;
export const STYLE_BODY_MAX_BYTES = 64 * 1024;
export const PERSONAL_INSTRUCTIONS_MAX_BYTES = 32 * 1024;

export const USER_STYLE_ID_RE = /^user-[a-z0-9][a-z0-9-]{3,63}$/;

export function isValidUserStyleId(id: string): boolean {
	return USER_STYLE_ID_RE.test(id);
}

const utf8Encoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
	return utf8Encoder.encode(text).length;
}

function isStyleIcon(value: string): value is TeachingStyleIcon {
	return (TEACHING_STYLE_ICONS as readonly string[]).includes(value);
}

const KEYS = new Set(["name", "description", "icon", "base", "requireQuestion"]);

/** Parse a style file. Throws TeachingStyleParseError on any grammar violation. */
export function parseTeachingStyleFile(text: string): TeachingStyleFile {
	const cleaned = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
	const lines = cleaned.replace(/\r\n/g, "\n").split("\n");
	if (lines[0]?.trimEnd() !== "---") throw new TeachingStyleParseError("style file must start with a --- frontmatter line");
	const close = lines.findIndex((line, i) => i >= 1 && line.trimEnd() === "---");
	if (close === -1) throw new TeachingStyleParseError("frontmatter is not closed with a --- line");
	const fields = new Map<string, string>();
	for (const line of lines.slice(1, close)) {
		if (line.trim() === "") continue;
		const colon = line.indexOf(":");
		if (colon === -1) throw new TeachingStyleParseError(`frontmatter line is not "key: value": ${line}`);
		const key = line.slice(0, colon).trim();
		if (!KEYS.has(key)) throw new TeachingStyleParseError(`unknown frontmatter key: ${key}`);
		if (fields.has(key)) throw new TeachingStyleParseError(`duplicate frontmatter key: ${key}`);
		fields.set(key, line.slice(colon + 1).trim());
	}
	const name = fields.get("name");
	if (!name) throw new TeachingStyleParseError("frontmatter needs a non-empty name");
	const description = fields.get("description");
	if (!description) throw new TeachingStyleParseError("frontmatter needs a non-empty description");
	const icon = fields.get("icon");
	if (icon === undefined || !isStyleIcon(icon)) {
		throw new TeachingStyleParseError(`icon must be one of ${TEACHING_STYLE_ICONS.join(", ")}`);
	}
	const baseValue = fields.get("base");
	if (baseValue !== undefined && baseValue !== "true" && baseValue !== "false") {
		throw new TeachingStyleParseError(`base must be true or false, got: ${baseValue}`);
	}
	const requireQuestionValue = fields.get("requireQuestion");
	if (requireQuestionValue !== undefined && requireQuestionValue !== "true" && requireQuestionValue !== "false") {
		throw new TeachingStyleParseError(`requireQuestion must be true or false, got: ${requireQuestionValue}`);
	}
	return {
		name,
		description,
		icon,
		base: baseValue === "true",
		requireQuestion: requireQuestionValue === "true",
		body: lines.slice(close + 1).join("\n").trim(),
	};
}

/** Serialize a TeachingStyleFile back to frontmatter + markdown body. */
export function formatTeachingStyleFile(file: TeachingStyleFile): string {
	const header = [
		"---",
		`name: ${file.name.trim()}`,
		`description: ${file.description.trim()}`,
		`icon: ${file.icon}`,
		`base: ${file.base ? "true" : "false"}`,
		`requireQuestion: ${file.requireQuestion ? "true" : "false"}`,
		"---",
	].join("\n");
	const body = file.body.trim();
	return body ? `${header}\n\n${body}\n` : `${header}\n`;
}

export type TeachingStyleValidationResult =
	| { ok: true; file: TeachingStyleFile }
	| { ok: false; error: string };

function firstError(errors: (string | undefined)[]): string | undefined {
	return errors.find(error => error !== undefined);
}

function textError(value: unknown, field: "name" | "description", max: number): string | undefined {
	if (typeof value !== "string") return `${field} must be a non-empty string`;
	const text = value.trim();
	if (!text || text.length > max) return `${field} must contain 1 to ${max} characters`;
	return /[\r\n]/.test(text) ? `${field} must be a single line` : undefined;
}

function booleanError(value: unknown, field: "base" | "requireQuestion"): string | undefined {
	return value === undefined || typeof value === "boolean" ? undefined : `${field} must be a boolean`;
}

function bodyError(value: unknown): string | undefined {
	if (typeof value !== "string") return "body must be a string";
	return utf8ByteLength(value.trim()) > STYLE_BODY_MAX_BYTES ? `body must not exceed ${STYLE_BODY_MAX_BYTES} bytes` : undefined;
}

function readIcon(value: unknown): TeachingStyleIcon | undefined {
	return typeof value === "string" && isStyleIcon(value) ? value : undefined;
}

/** Validate a style payload from POST /api/styles or PUT /api/styles/[id]. */
export function validateTeachingStyleInput(raw: unknown): TeachingStyleValidationResult {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { ok: false, error: "body must be a JSON object" };
	}
	const record = raw as Record<string, unknown>;
	const icon = readIcon(record.icon);
	const iconMessage = `icon must be one of ${TEACHING_STYLE_ICONS.join(", ")}`;
	const error = firstError([
		textError(record.name, "name", STYLE_NAME_MAX_LENGTH),
		textError(record.description, "description", STYLE_DESCRIPTION_MAX_LENGTH),
		icon === undefined ? iconMessage : undefined,
		booleanError(record.base, "base"),
		booleanError(record.requireQuestion, "requireQuestion"),
		bodyError(record.body),
	]);
	if (error === undefined && icon !== undefined) {
		return {
			ok: true,
			file: {
				name: String(record.name).trim(),
				description: String(record.description).trim(),
				icon,
				base: record.base === true,
				requireQuestion: record.requireQuestion === true,
				body: String(record.body).trim(),
			},
		};
	}
	return { ok: false, error: error ?? iconMessage };
}

/** Build an "Imported" user style when any legacy teacher pedagogy
 *  fragment (matching the Socratic style directory) has an enabled override;
 *  returns null if none are enabled. */
export function buildImportedStyleFromTeacherOverrides(params: {
	socraticFragments: ReadonlyArray<{ file: string; text: string }>;
	switches: Record<string, boolean>;
	readOverride: (segmentPath: string) => string | null;
}): TeachingStyleFile | null {
	let hasAnyOverride = false;
	const parts: string[] = [];

	for (const { file, text: socraticText } of params.socraticFragments) {
		const segmentPath = `teacher/${file}`;
		const override = params.switches[segmentPath] === true ? params.readOverride(segmentPath) : null;
		if (override !== null) {
			hasAnyOverride = true;
		}
		const text = (override ?? socraticText).trim();
		if (text) parts.push(text);
	}

	if (!hasAnyOverride) return null;

	return {
		name: "Imported",
		description: "Your previous teacher prompt edits, converted to a style.",
		icon: "Lightbulb",
		base: true,
		requireQuestion: false,
		body: parts.join("\n\n---\n\n"),
	};
}
