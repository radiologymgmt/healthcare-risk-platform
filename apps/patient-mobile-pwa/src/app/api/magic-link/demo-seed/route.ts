import { NextResponse, type NextRequest } from "next/server";
import { getCloudRunAuthHeaders } from "@healthcare/shared-contracts";

const RULES_ENGINE_API_URL =
  process.env.RULES_ENGINE_API_URL?.replace(/\/$/, "") ?? "http://127.0.0.1:4001";

export async function POST(request: NextRequest) {
  if (process.env.NODE_ENV === "production" && process.env.DEMO_MODE !== "true") {
    return NextResponse.json({ error: "Disabled in production" }, { status: 403 });
  }
  const body = await request.text();
  try {
    const authHeaders = await getCloudRunAuthHeaders(RULES_ENGINE_API_URL);
    const upstream = await fetch(`${RULES_ENGINE_API_URL}/api/v1/magic-link/demo-seed`, {
      method: "POST",
      headers: {
        ...authHeaders,
        "content-type": "application/json",
      },
      body: body || "{}",
      cache: "no-store",
    });
    const text = await upstream.text();
    return new NextResponse(text, {
      status: upstream.status,
      headers: { "content-type": "application/json" },
    });
  } catch {
    return NextResponse.json({ error: "Rules Engine API unreachable" }, { status: 502 });
  }
}
