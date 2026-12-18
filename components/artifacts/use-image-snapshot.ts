"use client";

import { useContext, useEffect, useState } from "react";
import { ChatActionsContext } from "@/components/chat";
import type { ImageSnapshot } from "@/src/core";

const isPixelSize = (n: number) => Number.isInteger(n) && n > 0;

export function useImageSnapshot(snapshotId?: string): { image?: ImageSnapshot; failed: boolean } {
	const chatId = useContext(ChatActionsContext)?.chatId;
	const key = chatId && snapshotId ? `${chatId}/${snapshotId}` : undefined;
	const [loaded, setLoaded] = useState<{ key: string; image?: ImageSnapshot; failed: boolean }>();
	useEffect(() => {
		if (!key) return;
		const controller = new AbortController();
		void fetch(`/api/chats/${encodeURIComponent(chatId!)}/images/${encodeURIComponent(snapshotId!)}`, { signal: controller.signal, cache: "no-store" })
			.then(async (response) => {
				if (!response.ok) throw new Error("Image snapshot unavailable");
				const image = await response.json() as ImageSnapshot;
				const isImage = image.mimeType === "image/png" || image.mimeType === "image/jpeg";
				const isValid = isImage && typeof image.data === "string" && isPixelSize(image.width) && isPixelSize(image.height);
				if (!isValid) throw new Error("Invalid image snapshot");
				if (!controller.signal.aborted) setLoaded({ key, image, failed: false });
			})
			.catch(() => { if (!controller.signal.aborted) setLoaded({ key, failed: true }); });
		return () => controller.abort();
	}, [key, chatId, snapshotId]);
	return loaded && loaded.key === key ? loaded : { failed: Boolean(snapshotId && !chatId) };
}
