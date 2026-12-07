// src/app/api/auth/verify-email/confirm/route.ts
import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase-server";
import { rateLimit } from "@/lib/rate-limit";
import { getClientIp } from "@/lib/request-ip";
import { isValidUuid } from "@/lib/validators";

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);
  const limitResult = await rateLimit(`verify-confirm:${ip}`, 10, 60000);
  if (!limitResult.success) {
    return NextResponse.json(
      { error: "Too many verification attempts. Please try again shortly." },
      { status: 429 }
    );
  }

  try {
    const body = await req.json().catch(() => ({}));
    const token = typeof body?.token === "string" ? body.token.trim() : "";

    if (!token || !isValidUuid(token)) {
      return NextResponse.json({ error: "Invalid or expired verification link." }, { status: 400 });
    }

    const supabase = createServerSupabaseClient();

    // 1. Fetch user by verification token (using maybeSingle; never log raw token)
    const { data: user, error: fetchError } = await supabase
      .from("users")
      .select("id, email, is_email_verified, email_verification_expires_at, active_subscription_id")
      .eq("email_verification_token", token)
      .maybeSingle();

    if (fetchError || !user) {
      return NextResponse.json({ error: "Invalid or expired verification link." }, { status: 400 });
    }

    // 2. Enforce token expiration (M-4)
    if (
      user.email_verification_expires_at &&
      new Date(user.email_verification_expires_at).getTime() < Date.now()
    ) {
      await supabase
        .from("users")
        .update({
          email_verification_token: null,
          email_verification_expires_at: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", user.id);

      return NextResponse.json(
        { error: "Verification link has expired. Please request a new one." },
        { status: 400 }
      );
    }

    // 3. Mark email as verified and clear the token & expiry
    const { error: updateError } = await supabase
      .from("users")
      .update({
        is_email_verified: true,
        email_verification_token: null,
        email_verification_expires_at: null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", user.id);

    if (updateError) {
      console.error("[verify-email/confirm] DB update error:", updateError.code);
      return NextResponse.json(
        { error: "Failed to verify email. Please try again." },
        { status: 500 }
      );
    }

    // 4. H-6: Grant 30-day free trial ONLY upon email verification (if user has 0 prior subscriptions)
    let trialActivated = false;
    try {
      const { count: priorSubCount } = await supabase
        .from("subscriptions")
        .select("id", { count: "exact", head: true })
        .eq("user_id", user.id);

      if ((priorSubCount ?? 0) === 0 && !user.active_subscription_id) {
        const { data: trialPlan } = await supabase
          .from("plans")
          .select("id, total_minutes")
          .eq("name", "free_trial")
          .eq("is_active", true)
          .maybeSingle();

        if (trialPlan) {
          const startedAt = new Date();
          const endsAt = new Date();
          endsAt.setDate(endsAt.getDate() + 30);

          const { data: newSub } = await supabase
            .from("subscriptions")
            .insert({
              user_id: user.id,
              plan_id: trialPlan.id,
              status: "active",
              started_at: startedAt.toISOString(),
              ends_at: endsAt.toISOString(),
              minutes_used: 0,
              monthly_price_snapshot: 0,
              price_per_minute_snapshot: 0,
              total_minutes_snapshot: trialPlan.total_minutes ?? 50,
            })
            .select("id")
            .single();

          if (newSub) {
            await supabase
              .from("users")
              .update({ active_subscription_id: newSub.id })
              .eq("id", user.id);
            trialActivated = true;
          }
        }
      }
    } catch (trialErr) {
      console.error("[verify-email/confirm] Trial activation warning:", trialErr);
    }

    return NextResponse.json({ success: true, trialActivated });
  } catch (err: any) {
    console.error("[verify-email/confirm] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
