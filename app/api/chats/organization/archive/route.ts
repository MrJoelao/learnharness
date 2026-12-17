import { chatDirectory } from "@/src/server";

export { POST } from "../route";

export const dynamic = "force-dynamic";

export async function GET() {
	try {
		return Response.json(chatDirectory.readArchived());
	} catch (error) {
		return Response.json({ error: (error as Error).message }, { status: 500 });
	}
}
