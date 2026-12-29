import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { materialRangeSchema } from "./contracts/topic-split.ts";

export const MAX_COURSE_OUTLINE_TOPICS = 100;

const id = Type.String({ minLength: 1 });
export const courseOutlineTopicSchema = Type.Object({
	id: Type.String({ minLength: 1, maxLength: 256 }),
	title: Type.String({ minLength: 1, maxLength: 200 }),
	goal: Type.String({ maxLength: 4000 }),
	material: Type.Array(materialRangeSchema, { maxItems: 8 }),
});
export type CourseOutlineTopic = Static<typeof courseOutlineTopicSchema>;

export const COURSE_ICONS = ["book", "graduation-cap", "flask", "calculator", "code", "palette", "globe", "music"] as const;
export const COURSE_EMOJIS = {
	"📚": "Books", "📝": "Notes", "🎓": "Graduation", "🧪": "Chemistry",
	"🔬": "Microscope", "🧬": "Biology", "⚛️": "Physics", "📐": "Geometry",
	"📊": "Statistics", "💻": "Computing", "🌍": "Geography", "🏛️": "History",
	"🎨": "Art", "🎵": "Music", "🗣️": "Languages", "⚖️": "Law",
	"🩺": "Medicine", "💡": "Ideas", "🧠": "Psychology", "🌱": "Environment",
	"💼": "Business", "🚀": "Space", "🔧": "Engineering", "✨": "Sparkles",
} as const;
const legacyCourseIconSchema = Type.Union([...COURSE_ICONS, ...Object.keys(COURSE_EMOJIS) as (keyof typeof COURSE_EMOJIS)[]].map((icon) => Type.Literal(icon)));
export const courseIconSchema = Type.Union([
	legacyCourseIconSchema,
	Type.Unsafe<`lucide:${string}`>({ type: "string", pattern: "^lucide:[A-Z][A-Za-z0-9]{0,80}$" }),
	Type.Unsafe<`emoji:${string}`>({ type: "string", pattern: "^emoji:[a-f0-9]{1,6}(?:-[a-f0-9]{1,6}){0,14}$" }),
]);
export type CourseIconId = typeof COURSE_ICONS[number] | keyof typeof COURSE_EMOJIS | `lucide:${string}` | `emoji:${string}`;
export const DEFAULT_COURSE_ICON: CourseIconId = "book";

export const courseDetailsFields = {
	academicYear: Type.Optional(Type.String({ maxLength: 40 })),
	instructor: Type.Optional(Type.String({ maxLength: 160 })),
	examFormat: Type.Optional(Type.String({ maxLength: 160 })),
	description: Type.Optional(Type.String({ maxLength: 2000 })),
};

const courseSchema = Type.Object({
	...courseDetailsFields,
	instructions: Type.String(),
	icon: Type.Optional(courseIconSchema),
	appliedSplits: Type.Optional(Type.Array(id)),
	lastOutlineRequest: Type.Optional(id),
	// Accepted when reading courses saved before documents shared a single role.
	syllabusSourceId: Type.Optional(id),
	lessons: Type.Array(Type.Object({
		chatId: id,
		title: id,
		goal: Type.String(),
		material: Type.Optional(Type.Array(materialRangeSchema, { maxItems: 8 })),
		materialEdited: Type.Optional(Type.Boolean()),
	}, { additionalProperties: false })),
	sources: Type.Array(Type.Object({
		sourceId: Type.String({ pattern: "^[A-Za-z0-9_-]+$" }),
		name: id,
		physicalPages: Type.Optional(Type.Integer({ minimum: 1 })),
	}, { additionalProperties: false })),
}, { additionalProperties: false });

export type Course = Static<typeof courseSchema>;

export function isCourse(value: unknown): value is Course {
	return Value.Check(courseSchema, value)
		&& new Set(value.lessons.map((lesson) => lesson.chatId)).size === value.lessons.length
		&& new Set(value.sources.map((source) => source.sourceId)).size === value.sources.length;
}

export function emptyCourse(): Course {
	return { instructions: "", lessons: [], sources: [] };
}
