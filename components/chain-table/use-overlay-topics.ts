import { useCallback, useEffect, useState } from "react";
import type { TopicOrganization } from "@/src/core";

/** The overlay's own copy of the topic organization: the prop when given,
 *  else fetched while the overlay is open. */
export function useOverlayTopics(open: boolean, propTopicOrg: TopicOrganization | null | undefined) {
	const [overlayTopicOrg, setOverlayTopicOrg] = useState<TopicOrganization | null>(propTopicOrg ?? null);
	useEffect(() => {
		if (propTopicOrg) setOverlayTopicOrg(propTopicOrg);
	}, [propTopicOrg]);
	const readTopics = useCallback(async () => {
		try {
			const response = await fetch("/api/graph/topics", { cache: "no-store" });
			if (response.ok) {
				const body = (await response.json()) as TopicOrganization;
				setOverlayTopicOrg(body);
			}
		} catch {}
	}, []);
	useEffect(() => {
		if (open && !propTopicOrg) void readTopics();
	}, [open, propTopicOrg, readTopics]);
	return { overlayTopicOrg, readTopics };
}
