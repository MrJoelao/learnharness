"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { SidebarToggle } from "@/components/sidebar";
import { CoursePageContent } from "@/components/course-page-content";
import type { CourseDetailData } from "@/components/course-dashboard-types";

export function CourseWorkspace({ course }: { course: CourseDetailData }) {
	const router = useRouter();
	useEffect(() => {
		router.refresh();
	}, [router]);

	return (
		<div className="relative flex h-dvh min-w-0 flex-col overflow-hidden bg-background font-prose">
			<div className="pointer-events-none absolute left-3 top-2 z-20 flex items-center">
				<div className="pointer-events-auto">
					<SidebarToggle />
				</div>
			</div>
			<CoursePageContent course={course} mode="full" />
		</div>
	);
}
