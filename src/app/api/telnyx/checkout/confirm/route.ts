import Stripe from 'stripe';
import { NextRequest, NextResponse } from 'next/server';
import { verifyRequestJwt } from '@/lib/jwt-auth';
import { createServerSupabaseClient } from '@/lib/supabase-server';
import { createNumberOrder } from '@/lib/telnyx-api';

const stripeKey = process.env.STRIPE_SECRET_KEY;
const stripe = stripeKey ? new Stripe(stripeKey) : null;

export async function POST(req: NextRequest) {
  try {
    const payload = await verifyRequestJwt(req);
    if (!payload?.sub) {
      return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    }

    const body = await req.json();
    const { sessionId } = body;

    if (!sessionId) {
      return NextResponse.json({ message: 'sessionId is required' }, { status: 400 });
    }

    if (!stripe) {
      return NextResponse.json({ message: 'Stripe is not configured' }, { status: 500 });
    }

    let session: Stripe.Checkout.Session;
    try {
      session = await stripe.checkout.sessions.retrieve(sessionId);
    } catch (err) {
      console.error('[telnyx/checkout/confirm] Stripe retrieve failed:', err);
      return NextResponse.json({ message: 'Invalid Stripe session' }, { status: 400 });
    }

    if (session.payment_status !== 'paid') {
      return NextResponse.json({ message: 'Payment not completed on Stripe' }, { status: 400 });
    }

    const metadata = session.metadata || {};
    const userId = metadata.user_id;
    const phoneNumber = metadata.phone_number;
    const itemCost = parseFloat(metadata.cost || '2.50');
    const customerReference = `STRIPE:${sessionId}`;
    let regulatoryRequirements = {};
    try {
      if (metadata.regulatory_requirements) {
        regulatoryRequirements = JSON.parse(metadata.regulatory_requirements);
      }
    } catch (e) {}

    if (!phoneNumber || !userId) {
      return NextResponse.json({ message: 'Invalid session metadata' }, { status: 400 });
    }

    // Ensure session belongs to authenticated caller
    if (userId !== payload.sub) {
      return NextResponse.json({ message: 'Forbidden: Session does not belong to this user' }, { status: 403 });
    }

    const supabase = createServerSupabaseClient();

    // Prevent replay / duplicate orders for the same Stripe checkout session
    const { data: existingOrder } = await supabase
      .from('phone_orders')
      .select('order_id, status, phone_number')
      .eq('customer_reference', customerReference)
      .maybeSingle();

    if (existingOrder) {
      return NextResponse.json({
        success: true,
        alreadyProcessed: true,
        order: existingOrder,
      });
    }

    // Place order via Telnyx API
    const order = await createNumberOrder(phoneNumber, customerReference, regulatoryRequirements);

    await supabase.from('phone_orders').insert({
      user_id: userId,
      order_id: order.id,
      status: order.status,
      phone_number: phoneNumber,
      customer_reference: customerReference,
      requirements_met: order.requirementsMet,
      sub_order_ids: order.subOrderIds || [],
    });

    await supabase.from('phone_numbers').upsert(
      {
        user_id: userId,
        phone_number: phoneNumber,
        status: order.status === 'success' ? 'active' : 'pending',
        country_code: phoneNumber.startsWith('+44') ? 'GB' : phoneNumber.startsWith('+49') ? 'DE' : 'US',
        type: 'local',
        capabilities: { voice: true, sms: true },
      },
      { onConflict: 'phone_number' }
    );

    const { data: userRecord } = await supabase
      .from('users')
      .select('email, full_name')
      .eq('id', userId)
      .single();

    const now = new Date();
    const periodEnd = new Date(now);
    periodEnd.setDate(periodEnd.getDate() + 30);

    await supabase.from('invoices').insert({
      user_id: userId,
      invoice_number: `INV-TEL-${Math.floor(100000 + Math.random() * 900000)}`,
      plan_name: `Phone Number (${phoneNumber})`,
      type: 'phone_number',
      amount: itemCost,
      status: 'paid',
      billing_name: userRecord?.full_name || 'Customer',
      billing_email: userRecord?.email || '',
      period_start: now.toISOString(),
      period_end: periodEnd.toISOString(),
      created_at: now.toISOString(),
    });

    return NextResponse.json({ success: true, order });
  } catch (error: any) {
    console.error('[API /telnyx/checkout/confirm Error]', error);
    return NextResponse.json({ message: error.message || 'Payment confirmation failed' }, { status: 500 });
  }
}
