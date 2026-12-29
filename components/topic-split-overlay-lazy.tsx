"use client";

import dynamic from "next/dynamic";

export const LazyTopicSplitOverlay = dynamic(() => import("./topic-split-overlay-entry").then((entry) => entry.TopicSplitOverlay));
