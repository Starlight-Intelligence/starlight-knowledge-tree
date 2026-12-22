import { NextResponse } from "next/server";
import { handleJoin, handleState, publicState, type ProductConfig } from "@/lib/demand-capture/handler";
import { adoptOldAddress, isKvConfigured } from "@/lib/demand-capture/store";

export const dynamic = "force-dynamic";

const product: ProductConfig = {
  id: "starlight-knowledge-tree",
  stage: "building",
  waitlist: { enabled: true, publicCountThreshold: 25, foundingCohort: 50 },
};

const unavailable = { error: "The waitlist is not taking names right now. Please try again later." };

// No storage means no signup is accepted, never a fake success. The cause goes to the log, not to
// the visitor.
export async function POST(req: Request) {
  const parsed: unknown = await req.json().catch(() => null);
  const body = (parsed && typeof parsed === "object" ? parsed : {}) as Record<string, unknown>;
  if (body.productId !== product.id) return NextResponse.json({ error: "Unknown product" }, { status: 404 });
  try {
    // Only for a request handleJoin will accept: nothing is touched without consent.
    if (typeof body.email === "string" && body.email.includes("@") && body.consent === true) {
      await adoptOldAddress(product.id, body.email.trim().toLowerCase());
    }
    const { status, body: out } = await handleJoin(product, body, req);
    return NextResponse.json(out, { status });
  } catch (error) {
    console.error("[waitlist] join failed", error);
    return NextResponse.json(unavailable, { status: 503 });
  }
}

export async function GET(req: Request) {
  const productId = new URL(req.url).searchParams.get("productId") || product.id;
  if (productId !== product.id) return NextResponse.json({ error: "Unknown product" }, { status: 404 });
  if (!isKvConfigured()) {
    return NextResponse.json({ ...publicState(product, 0), configured: false }, { status: 503 });
  }
  try {
    const { status, body } = await handleState(product);
    return NextResponse.json({ ...body, configured: true }, { status });
  } catch (error) {
    console.error("[waitlist] state failed", error);
    return NextResponse.json(unavailable, { status: 503 });
  }
}
