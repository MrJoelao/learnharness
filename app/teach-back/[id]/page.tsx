import "@/components/topic-split-chat/styles.css";
import { TeachBackNotFound, TeachBackView } from "@/components/teach-back-view";
import { getTeachBackForClient } from "@/src/server";

export const dynamic = "force-dynamic";

export default async function TeachBackPage({ params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const teachBack = getTeachBackForClient(id);
	if (!teachBack) {
		return <TeachBackNotFound />;
	}
	return <TeachBackView initialTeachBack={teachBack} />;
}
