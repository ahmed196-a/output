import Stripe from "stripe";
import { NextRequest, NextResponse } from "next/server";
import { verifyRequestJwt } from "@/lib/jwt-auth";
import { createServerSupabaseClient } from "@/lib/supabase-server";
import { getAppBaseUrl } from "@/utils/url-helper";
import { isValidUuid } from "@/lib/validators";

const stripeKey = process.env.STRIPE_SECRET_KEY;
const stripe = stripeKey ? new Stripe(stripeKey) : null;

const ENV_PRICE_MAP: Record<string, string | undefined> = {
  beginner: process.env.NEXT_PUBLIC_STRIPE_PRICE_BEGINNER,
  starter: process.env.NEXT_PUBLIC_STRIPE_PRICE_BEGINNER,
  pro: process.env.NEXT_PUBLIC_STRIPE_PRICE_PRO,
  growth: process.env.NEXT_PUBLIC_STRIPE_PRICE_PRO,
  enterprise: process.env.NEXT_PUBLIC_STRIPE_PRICE_ENTERPRISE,
};

/**
 * POST /api/checkout
 * Body: { planId: string }
 *
 * Server-side price lookup only (never trusts client priceId or planName).
 */
export async function POST(req: NextRequest) {
  if (!stripe) {
    return NextResponse.json(
      { error: "Payment service is not configured." },
      { status: 500 }
    );
  }

  try {
    const body = await req.json().catch(() => ({}));
    const rawPlanId = typeof body?.planId === "string" ? body.planId.trim() : "";

    if (!rawPlanId || rawPlanId.length > 100) {
      return NextResponse.json(
        { error: "A valid planId is required." },
        { status: 400 }
      );
    }

    const supabase = createServerSupabaseClient();

    // Look up authoritative plan from public.plans (never trust client priceId/planName)
    const { data: plan, error: planErr } = isValidUuid(rawPlanId)
      ? await supabase
          .from("plans")
          .select("id, name, display_name, monthly_price, stripe_price_id, is_active")
          .eq("id", rawPlanId)
          .eq("is_active", true)
          .maybeSingle()
      : await supabase
          .from("plans")
          .select("id, name, display_name, monthly_price, stripe_price_id, is_active")
          .eq("name", rawPlanId.toLowerCase())
          .eq("is_active", true)
          .maybeSingle();

    if (planErr || !plan) {
      return NextResponse.json(
        { error: "Selected plan is invalid or inactive." },
        { status: 400 }
      );
    }

    const monthlyPrice = Number(plan.monthly_price ?? 0);
    if (!Number.isFinite(monthlyPrice) || monthlyPrice <= 0) {
      return NextResponse.json(
        { error: "Free plans do not require Stripe checkout." },
        { status: 400 }
      );
    }

    const authoritativePriceId =
      (plan.stripe_price_id && plan.stripe_price_id.startsWith("price_")
        ? plan.stripe_price_id
        : null) ||
      ENV_PRICE_MAP[String(plan.name || "").toLowerCase()] ||
      null;

    if (!authoritativePriceId) {
      console.error("[/api/checkout] Plan is missing a server-side Stripe price ID:", plan.name);
      return NextResponse.json(
        { error: "This plan is not configured for online checkout." },
        { status: 500 }
      );
    }

    const payload = await verifyRequestJwt(req);
    const hasClientSession = Boolean(
      req.cookies.get("token")?.value ||
      req.cookies.get(process.env.NEXT_PUBLIC_AUTH_COOKIE_NAME ?? "voiceos_auth_token")?.value
    );
    const isLoggedIn = Boolean(payload?.sub && hasClientSession);

    const authoritativePlanId = String(plan.id);
    const authoritativePlanName = String(plan.name);

    const metadata: Record<string, string> = {
      plan_id: authoritativePlanId,
      plan_name: authoritativePlanName,
    };

    if (isLoggedIn && payload?.sub) {
      metadata.user_id = payload.sub;
    }

    const baseUrl = getAppBaseUrl(req);
    const encodedPlanId = encodeURIComponent(authoritativePlanId);
    const encodedPlanName = encodeURIComponent(authoritativePlanName);

    const successUrl = isLoggedIn
      ? `${baseUrl}/dashboard?checkout=success&session_id={CHECKOUT_SESSION_ID}&plan_id=${encodedPlanId}&plan_name=${encodedPlanName}`
      : `${baseUrl}/auth/register?session_id={CHECKOUT_SESSION_ID}&plan_id=${encodedPlanId}&plan_name=${encodedPlanName}`;

    const cancelUrl = isLoggedIn
      ? `${baseUrl}/dashboard`
      : `${baseUrl}/pricing`;

    const session = await stripe.checkout.sessions.create({
      payment_method_types: ["card"],
      mode: "subscription",
      line_items: [{ price: authoritativePriceId, quantity: 1 }],
      metadata,
      success_url: successUrl,
      cancel_url: cancelUrl,
    });

    return NextResponse.json({ url: session.url });
  } catch (err) {
    console.error("[/api/checkout]", err);
    return NextResponse.json({ error: "Checkout failed. Please try again." }, { status: 500 });
  }
}
