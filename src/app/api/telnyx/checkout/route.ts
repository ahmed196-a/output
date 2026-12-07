import Stripe from "stripe";
import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { verifyRequestJwt } from "@/lib/jwt-auth";
import { createServerSupabaseClient } from "@/lib/supabase-server";
import { createNumberOrder } from "@/lib/telnyx-api";
import { getAppBaseUrl } from "@/utils/url-helper";
import { isValidPhoneNumber } from "@/lib/validators";

const stripeKey = process.env.STRIPE_SECRET_KEY;
const stripe = stripeKey ? new Stripe(stripeKey) : null;

// Authoritative server-side monthly phone number tariff (USD) — never trust client `cost`
const SERVER_PHONE_NUMBER_PRICE_USD = Number(
  process.env.PHONE_NUMBER_MONTHLY_PRICE_USD || "2.50"
);

export async function POST(req: NextRequest) {
  try {
    const payload = await verifyRequestJwt(req);
    if (!payload?.sub) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }
    const userId = payload.sub;

    const body = await req.json();
    const { phoneNumber, customerReference, regulatoryRequirements, selectedAgentId } = body;

    if (!isValidPhoneNumber(phoneNumber)) {
      return NextResponse.json({ message: "Valid phoneNumber is required" }, { status: 400 });
    }
    const cleanPhone = phoneNumber.trim();

    const supabase = createServerSupabaseClient();

    // Check user eligibility for 1st Free Number
    const [{ count: numCount }, { count: orderCount }] = await Promise.all([
      supabase
        .from("phone_numbers")
        .select("id", { count: "exact", head: true })
        .eq("user_id", userId),
      supabase
        .from("phone_orders")
        .select("id", { count: "exact", head: true })
        .eq("user_id", userId),
    ]);

    const existingCount = (numCount ?? 0) + (orderCount ?? 0);
    let claimedFreeSlot = false;
    const pendingOrderKey = `PENDING_FREE_${crypto.randomUUID()}`;

    // 1st Number is FREE: atomically claim the single free-number slot via unique index BEFORE calling Telnyx
    if (existingCount === 0) {
      const { error: lockErr } = await supabase.from("phone_orders").insert({
        user_id: userId,
        order_id: pendingOrderKey,
        status: "pending_lock",
        phone_number: cleanPhone,
        customer_reference: customerReference || "WEB_PORTAL_FREE",
        is_free_initial: true,
        requirements_met: false,
        sub_order_ids: [],
      });

      if (!lockErr) {
        claimedFreeSlot = true;
      } else if (lockErr.code === "23505") {
        // Concurrent request already claimed the user's free initial number
        claimedFreeSlot = false;
      } else {
        console.error("[/api/telnyx/checkout] Free-slot lock error:", lockErr);
        return NextResponse.json(
          { message: "Unable to process number order at this time." },
          { status: 500 }
        );
      }
    }

    if (claimedFreeSlot) {
      try {
        const order = await createNumberOrder(
          cleanPhone,
          customerReference,
          regulatoryRequirements
        );

        await supabase
          .from("phone_orders")
          .update({
            order_id: order.id,
            status: order.status,
            requirements_met: order.requirementsMet,
            sub_order_ids: order.subOrderIds || [],
            updated_at: new Date().toISOString(),
          })
          .eq("order_id", pendingOrderKey)
          .eq("user_id", userId);

        await supabase.from("phone_numbers").upsert(
          {
            user_id: userId,
            phone_number: cleanPhone,
            status: order.status === "success" ? "active" : "pending",
            country_code: cleanPhone.startsWith("+44")
              ? "GB"
              : cleanPhone.startsWith("+49")
              ? "DE"
              : "US",
            type: "local",
            capabilities: { voice: true, sms: true },
          },
          { onConflict: "phone_number" }
        );

        const { data: userRecord } = await supabase
          .from("users")
          .select("email, full_name")
          .eq("id", userId)
          .single();

        const now = new Date();
        const periodEnd = new Date(now);
        periodEnd.setDate(periodEnd.getDate() + 30);

        await supabase.from("invoices").insert({
          user_id: userId,
          invoice_number: `INV-TEL-${Math.floor(100000 + Math.random() * 900000)}`,
          plan_name: `Phone Number (${cleanPhone}) - Free Initial Line`,
          type: "phone_number",
          amount: 0.0,
          status: "paid",
          billing_name: userRecord?.full_name || "Customer",
          billing_email: userRecord?.email || "",
          period_start: now.toISOString(),
          period_end: periodEnd.toISOString(),
          created_at: now.toISOString(),
        });

        return NextResponse.json({ success: true, isFree: true, order });
      } catch (orderErr) {
        // Release the atomic free-slot lock if Telnyx failed before placing the order
        await supabase
          .from("phone_orders")
          .delete()
          .eq("order_id", pendingOrderKey)
          .eq("user_id", userId);
        throw orderErr;
      }
    }

    // 2nd Number Onward: Always requires Stripe Payment with server-side price
    if (!stripe) {
      return NextResponse.json(
        { message: "Payment service is not configured." },
        { status: 500 }
      );
    }

    const itemCost =
      Number.isFinite(SERVER_PHONE_NUMBER_PRICE_USD) && SERVER_PHONE_NUMBER_PRICE_USD >= 0.5
        ? SERVER_PHONE_NUMBER_PRICE_USD
        : 2.5;
    const amountInCents = Math.round(itemCost * 100);
    const baseUrl = getAppBaseUrl(req);

    const session = await stripe.checkout.sessions.create({
      payment_method_types: ["card"],
      mode: "subscription",
      line_items: [
        {
          price_data: {
            currency: "usd",
            product_data: {
              name: `Phone Number Subscription (${cleanPhone})`,
              description: `Monthly line rental & carrier routing (${cleanPhone})`,
            },
            unit_amount: amountInCents,
            recurring: {
              interval: "month",
            },
          },
          quantity: 1,
        },
      ],
      metadata: {
        user_id: userId,
        phone_number: cleanPhone,
        cost: itemCost.toFixed(2),
        customer_reference: customerReference || `PORTAL_${Date.now()}`,
        regulatory_requirements: JSON.stringify(regulatoryRequirements || {}),
        selected_agent_id: typeof selectedAgentId === "string" ? selectedAgentId : "",
        type: "phone_number_purchase",
      },
      success_url: `${baseUrl}/phone-numbers?payment=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${baseUrl}/phone-numbers?payment=cancelled`,
    });

    return NextResponse.json({ url: session.url });
  } catch (error: any) {
    console.error("[API /telnyx/checkout Error]", error);
    return NextResponse.json({ message: "Phone number checkout failed." }, { status: 500 });
  }
}
