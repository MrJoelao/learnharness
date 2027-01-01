"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ColdAssessmentView } from "@/components/cold-assessment-view";
import "@/components/topic-split-chat/styles.css";
import { TeachBackView } from "@/components/teach-back-view";
import type { ClientColdAssessment, ClientTeachBack } from "@/src/core";

type Attempt =
	| { kind: "assessment"; record: ClientColdAssessment }
	| { kind: "recall"; record: ClientTeachBack };

export function CourseAttempt({ id, kind, courseHref, courseId }: {
	id: string;
	kind: Attempt["kind"];
	courseHref: string;
	courseId: string;
}) {
	const [state, setState] = useState<Attempt | "loading" | "error">("loading");

	useEffect(() => {
		const controller = new AbortController();
		const path = kind === "assessment" ? "assessments" : "teach-back";
		fetch(`/api/${path}/${encodeURIComponent(id)}`, { cache: "no-store", signal: controller.signal })
			.then(async (response) => {
				if (!response.ok) throw new Error("Could not open this activity.");
				const data: { assessment?: ClientColdAssessment; teachBack?: ClientTeachBack } = await response.json();
				if (controller.signal.aborted) return;
				if (kind === "assessment" && data.assessment) {
					setState({ kind, record: data.assessment });
				} else if (kind === "recall" && data.teachBack) {
					setState({ kind, record: data.teachBack });
				} else {
					setState("error");
				}
			})
			.catch(() => { if (!controller.signal.aborted) setState("error"); });
		return () => controller.abort();
	}, [id, kind]);

	if (state === "loading") return <p role="status" className="p-6 text-sm text-muted-foreground">Opening activity…</p>;
	if (state === "error") return (
		<div className="space-y-2 p-6">
			<p role="alert">Could not open this activity.</p>
			<Link href={courseHref} className="text-sm underline">Return to study</Link>
		</div>
	);

	return state.kind === "assessment"
		? <ColdAssessmentView initialAssessment={state.record} courseHref={courseHref} />
		: <TeachBackView initialTeachBack={state.record} courseHref={courseHref} courseId={courseId} />;
}
