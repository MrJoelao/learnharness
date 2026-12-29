import { useId, type ChangeEvent } from "react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { Course } from "@/src/core";

export const courseDetails = [
	{ name: "academicYear", label: "Academic year", maxLength: 40, placeholder: "e.g. 2026–2027" },
	{ name: "instructor", label: "Instructor", maxLength: 160 },
	{ name: "examFormat", label: "Exam format", maxLength: 160, placeholder: "e.g. Written and oral" },
	{ name: "description", label: "Description", maxLength: 2000, placeholder: "What does this course cover?" },
] as const;

type DetailName = typeof courseDetails[number]["name"];
export type CourseDetails = Pick<Course, DetailName>;

export function CourseDetailsFields({ course, onChange, guided, disabled }: {
	course?: CourseDetails;
	guided?: boolean;
	disabled?: boolean;
	onChange?: (name: DetailName, value: string) => void;
}) {
	const examOptions = useId();
	const now = new Date();
	const academicYear = now.getFullYear() - (now.getMonth() < 8 ? 1 : 0);
	const years = Array.from({ length: 16 }, (_, index) => {
		const start = academicYear + 5 - index;
		return `${start}–${start + 1}`;
	});
	return (
		<div className={guided ? "grid gap-3 sm:grid-cols-3" : onChange ? "grid gap-3" : "grid gap-3 sm:grid-cols-2"}>
			{courseDetails.map(({ name, label, maxLength, ...options }) => {
				const props = {
					name, maxLength, disabled, ...options,
					...(onChange ? {
						value: course?.[name] ?? "",
						onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(name, event.currentTarget.value),
					} : { defaultValue: course?.[name] }),
				};
				return (
					<label key={name} className={`grid min-w-0 gap-2 text-sm font-medium ${name === "description" || (!onChange && name === "examFormat") ? "sm:col-span-full" : ""}`}>
						{label}
						{name === "academicYear" && onChange ? (
							<select name={name} disabled={disabled} value={course?.academicYear ?? ""} onChange={(event) => onChange(name, event.currentTarget.value)}
								className="lh-field h-9 w-full min-w-0 rounded-md border px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring">
								<option value="">Select academic year</option>
								{years.map((year) => <option key={year} value={year}>{year}</option>)}
							</select>
						) : name === "description" ? <Textarea {...props} rows={3} /> : (
							<Input {...props} list={name === "examFormat" && onChange ? examOptions : undefined} />
						)}
					</label>
				);
			})}
			{onChange && <datalist id={examOptions}>
				<option value="Written" />
				<option value="Oral" />
				<option value="Written and oral" />
				<option value="Project" />
				<option value="Practical" />
			</datalist>}
		</div>
	);
}

export async function saveCourse(body: object | FormData): Promise<string> {
	const response = await fetch("/api/courses", {
		method: "POST",
		...(body instanceof FormData ? { body } : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
	});
	const result: unknown = await response.json();
	if (response.ok && result && typeof result === "object" && "id" in result && typeof result.id === "string" && result.id) {
		return result.id;
	}
	const message = result && typeof result === "object" && "error" in result && typeof result.error === "string" ? result.error : null;
	throw new Error(message ?? "Could not save the course.");
}
