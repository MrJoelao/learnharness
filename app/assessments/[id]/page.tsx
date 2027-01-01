import { ColdAssessmentNotFound, ColdAssessmentView } from "@/components/cold-assessment-view";
import "@/components/topic-split-chat/styles.css";
import { getAssessmentForClient } from "@/src/server";

export const dynamic = "force-dynamic";

export default async function ColdAssessmentPage({ params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const assessment = getAssessmentForClient(id);
	if (!assessment) {
		return <ColdAssessmentNotFound />;
	}
	return <ColdAssessmentView initialAssessment={assessment} />;
}
