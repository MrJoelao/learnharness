import type { ReactNode } from "react";
import Link from "next/link";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { studyGroupLabel, type StudyGroupView } from "@/components/study-group";

const ARROW = "flex size-7 shrink-0 items-center justify-center rounded-md";

function SiblingArrow({ id, label, children }: { id: string | undefined; label: string; children: ReactNode }) {
	if (!id) return <span role="link" aria-label={label} aria-disabled="true" className={`${ARROW} text-muted-foreground/30`}>{children}</span>;
	return <Link href={`/chat/${id}`} aria-label={label} title={label} className={`lh-no-drag ${ARROW} text-muted-foreground hover:bg-accent hover:text-foreground`}>{children}</Link>;
}

/** The topic chat's place in its subject, with the way to its siblings. */
export function StudyGroupBar({ group, centered = false }: { group: StudyGroupView; centered?: boolean }) {
	return (
		<nav aria-label="Topics" data-testid="study-group-bar" className={`mt-1 flex items-center gap-1 font-ui text-xs text-muted-foreground ${centered ? "justify-center" : "-ml-1.5"}`}>
			<SiblingArrow id={group.prevId} label="Previous topic"><ChevronLeftIcon aria-hidden="true" className="size-4" /></SiblingArrow>
			<span className="min-w-0 truncate">{studyGroupLabel(group)}</span>
			<SiblingArrow id={group.nextId} label="Next topic"><ChevronRightIcon aria-hidden="true" className="size-4" /></SiblingArrow>
		</nav>
	);
}
