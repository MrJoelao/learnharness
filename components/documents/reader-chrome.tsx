import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";

export function ReaderToolbar({ sidebarToggle, name, children }: {
	sidebarToggle: ReactNode;
	name: string;
	children?: ReactNode;
}) {
	return (
		<header className="lh-lights-gutter flex min-h-11 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b bg-background px-3 py-1">
			{sidebarToggle}
			<h1 className="mr-auto min-w-0 truncate text-sm font-medium" title={name}>{name}</h1>
			{children}
		</header>
	);
}

export function ReaderError({ message, onPick, onClose }: {
	message: string;
	onPick: () => void;
	onClose: () => void;
}) {
	return (
		<div className="m-auto max-w-md space-y-3 p-6">
			<p role="alert" className="text-sm">{message}</p>
			<div className="flex flex-wrap gap-2">
				<Button type="button" size="sm" onClick={onPick}>Open another file</Button>
				<Button type="button" size="sm" variant="ghost" onClick={onClose}>Close tab</Button>
			</div>
		</div>
	);
}
