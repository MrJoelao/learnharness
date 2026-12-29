"use client";

import { useEffect, useRef, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { useOptionalInteractionLayers } from "@/components/interaction-layers";
import { isInteractionScopeEligible } from "@/components/plugin-input-focus";
import { kbdEventForAction } from "@/src/core";
import type { LocalDocument } from "./document-tabs";
import { ReaderError, ReaderToolbar } from "./reader-chrome";

const PdfReader = dynamic(() => import("./pdf-reader"), { ssr: false, loading: LoadingReader });
const TextReader = dynamic(() => import("./text-reader"), { ssr: false, loading: LoadingReader });

function LoadingReader() {
	return <p role="status" className="m-auto p-6 text-sm text-muted-foreground">Opening file…</p>;
}

export default function DocumentReader({ item, active, onClose, onPick, sidebarToggle }: {
	item: LocalDocument;
	active: boolean;
	onClose: () => void;
	onPick: () => void;
	sidebarToggle: ReactNode;
}) {
	const reader = useRef<HTMLElement>(null);
	const controller = useOptionalInteractionLayers();

	useEffect(() => {
		if (active) reader.current?.focus({ preventScroll: true });
	}, [active]);

	useEffect(() => {
		if (!active) return;
		const action = kbdEventForAction("find");
		const find = () => {
			const root = reader.current;
			if (!root || !isInteractionScopeEligible(root, controller)) return;
			const search = root.querySelector<HTMLInputElement>('input[type="search"]');
			search?.focus({ preventScroll: true });
			search?.select();
		};
		window.addEventListener(action, find);
		return () => window.removeEventListener(action, find);
	}, [active, controller]);

	const props = { item, active, onClose, onPick, sidebarToggle };
	return (
		<section
			ref={reader}
			tabIndex={-1}
			aria-label={item.file.name}
			className="flex h-dvh min-w-0 flex-col overflow-hidden outline-none"
		>
			{item.format === "pdf" ? <PdfReader {...props} /> : item.format !== "unknown" ? <TextReader {...props} /> : <>
				<ReaderToolbar name={item.file.name} sidebarToggle={sidebarToggle} />
				<ReaderError message="Unsupported format. Choose a PDF, Markdown, TXT, or LaTeX file." onClose={onClose} onPick={onPick} />
			</>}
		</section>
	);
}
