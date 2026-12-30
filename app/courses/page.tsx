import { CoursesDashboard } from "@/components/courses-dashboard";
import { buildCoursesDashboardData } from "./course-dashboard-data";

export const dynamic = "force-dynamic";

export default function CoursesDashboardPage() {
	const data = buildCoursesDashboardData();
	return <CoursesDashboard data={data} />;
}
