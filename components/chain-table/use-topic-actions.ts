import { useEffect, useState } from "react";
import type { TopicAction, TopicOrganization } from "@/src/core";

async function fetchTopics() {
	const res = await fetch("/api/graph/topics", { cache: "no-store" });
	return res.ok ? ((await res.json()) as TopicOrganization) : null;
}

/** Ask the server to auto-organize; resolves to the status line to show. */
async function requestAutoOrganize(): Promise<{ ok: boolean; message: string }> {
	const res = await fetch("/api/graph/topics/refresh", { method: "POST" });
	const data = (await res.json()) as { topics?: number; error?: string; message?: string };
	if (!res.ok || data.error) return { ok: false, message: data.error || "Failed to organize topics" };
	return { ok: true, message: `Organized into ${data.topics ?? 0} topics` };
}

async function postTopic(action: TopicAction) {
	const res = await fetch("/api/graph/topics", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(action),
	});
	return res.ok ? ((await res.json()) as TopicOrganization) : null;
}

/** The topic organization the table shows: the prop when given, else the
 *  last fetched one (loaded lazily the first time TOPICS mode opens),
 *  plus the mutations that replace it. */
export function useTopicActions(propTopicOrg: TopicOrganization | null | undefined, groupBy: "sources" | "topics") {
	const [refreshingTopics, setRefreshingTopics] = useState(false);
	const [topicStatusMsg, setTopicStatusMsg] = useState<string | null>(null);
	const [fetchedTopicOrg, setFetchedTopicOrg] = useState<TopicOrganization | null>(propTopicOrg ?? null);
	const topicOrg = fetchedTopicOrg ?? propTopicOrg;

	const postTopicAction = async (action: TopicAction) => {
		try {
			const next = await postTopic(action);
			if (next) setFetchedTopicOrg(next);
		} catch (err) {
			console.error("[topics] action failed:", err);
		}
	};

	const runAutoOrganize = async () => {
		setRefreshingTopics(true);
		setTopicStatusMsg(null);
		try {
			const { ok, message } = await requestAutoOrganize();
			setTopicStatusMsg(message);
			const next = ok ? await fetchTopics() : null;
			if (next) setFetchedTopicOrg(next);
		} catch (err) {
			setTopicStatusMsg(err instanceof Error ? err.message : "Error connecting to server");
		} finally {
			setRefreshingTopics(false);
		}
	};

	useEffect(() => {
		if (propTopicOrg) setFetchedTopicOrg(propTopicOrg);
	}, [propTopicOrg]);

	useEffect(() => {
		if (!topicStatusMsg) return;
		const timer = setTimeout(() => setTopicStatusMsg(null), 4000);
		return () => clearTimeout(timer);
	}, [topicStatusMsg]);

	useEffect(() => {
		if (groupBy === "topics" && !topicOrg) {
			void fetchTopics()
				.then((data) => { if (data) setFetchedTopicOrg(data); })
				.catch(() => {});
		}
	}, [groupBy, topicOrg]);

	return { topicOrg, refreshingTopics, topicStatusMsg, postTopicAction, runAutoOrganize };
}
