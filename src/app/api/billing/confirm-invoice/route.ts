import Stripe from "stripe";
import { NextRequest, NextResponse } from "next/server";
import { verifyRequestJwt } from "@/lib/jwt-auth";
import { createServerSupabaseClient } from "@/lib/supabase-server";

const stripeKey = process.env.STRIPE_SECRET_KEY;
const stripe = stripeKey ? new Stripe(stripeKey) : null;

export async function POST(req: NextRequest) {
  const payload = await verifyRequestJwt(req);
  if (!payload?.sub) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!stripe) {
    return NextResponse.json({ error: "Payment service is not configured." }, { status: 500 });
  }

  try {
    const { sessionId, invoiceId } = await req.json();

    if (!sessionId || !invoiceId) {
      return NextResponse.json({ error: "sessionId and invoiceId are required." }, { status: 400 });
    }

    // Fail-closed Stripe session verification
    let session: Stripe.Checkout.Session;
    try {
      session = await stripe.checkout.sessions.retrieve(sessionId);
    } catch (err) {
      console.error("[confirm-invoice] Stripe session retrieve failed:", err);
      return NextResponse.json({ error: "Invalid or unverifiable Stripe payment session." }, { status: 400 });
    }

    if (session.payment_status !== "paid") {
      return NextResponse.json({ error: "Payment not completed on Stripe." }, { status: 400 });
    }

    // Verify Stripe metadata matches both authenticated user and target invoice
    if (session.metadata?.user_id !== payload.sub) {
      return NextResponse.json({ error: "Payment session does not belong to this user." }, { status: 403 });
    }

    if (session.metadata?.invoice_id !== invoiceId) {
      return NextResponse.json({ error: "Payment session does not match this invoice." }, { status: 400 });
    }

    const supabase = createServerSupabaseClient();

    // Prevent replay / double confirmation
    const { data: existingInvoice, error: fetchErr } = await supabase
      .from("invoices")
      .select("*")
      .eq("id", invoiceId)
      .eq("user_id", payload.sub)
      .single();

    if (fetchErr || !existingInvoice) {
      return NextResponse.json({ error: "Invoice not found." }, { status: 404 });
    }

    if (existingInvoice.status === "paid") {
      return NextResponse.json({ success: true, alreadyPaid: true, invoice: existingInvoice });
    }

    // Mark invoice as paid in DB
    const { data: updatedInvoice, error } = await supabase
      .from("invoices")
      .update({
        status: "paid",
        paid_at: new Date().toISOString(),
      })
      .eq("id", invoiceId)
      .eq("user_id", payload.sub)
      .select()
      .single();

    if (error) {
      console.error("[confirm-invoice DB Update Error]", error);
      return NextResponse.json({ error: "Failed to update invoice status." }, { status: 500 });
    }

    // If invoice is for a phone number, activate the phone number in DB
    if (updatedInvoice && updatedInvoice.plan_name) {
      const match = updatedInvoice.plan_name.match(/\(([^)]+)\)/);
      if (match && match[1]) {
        const num = match[1];
        await supabase
          .from("phone_numbers")
          .update({ status: "active" })
          .eq("phone_number", num)
          .eq("user_id", payload.sub);
      }
    }

    return NextResponse.json({ success: true, invoice: updatedInvoice });
  } catch (err: any) {
    console.error("[/api/billing/confirm-invoice]", err);
    return NextResponse.json({ error: "Payment confirmation failed." }, { status: 500 });
  }
}
