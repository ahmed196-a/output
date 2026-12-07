import { NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase-server";
import { rateLimit } from "@/lib/rate-limit";
import { getClientIp } from "@/lib/request-ip";
import { z } from "zod";

const hotLeadSchema = z.object({
  name: z.string().trim().min(1, "Name is required.").max(100, "Name is too long."),
  number: z
    .string()
    .trim()
    .min(6, "Valid phone number is required.")
    .max(24, "Phone number is too long.")
    .regex(/^[+0-9()\-\s]+$/, "Invalid phone number format."),
  industry: z.string().trim().max(80, "Industry is too long.").optional(),
});

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const limitResult = await rateLimit(`hot-leads:${ip}`, 5, 60000);
  if (!limitResult.success) {
    return NextResponse.json(
      { error: "Too many requests. Please try again later." },
      { status: 429 }
    );
  }

  try {
    const body = await request.json().catch(() => ({}));
    const validation = hotLeadSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json(
        { error: validation.error.errors[0]?.message || "Invalid request body." },
        { status: 400 }
      );
    }

    const leadData = {
      name: validation.data.name,
      number: validation.data.number,
      industry: validation.data.industry || "General",
    };

    const supabase = createServerSupabaseClient();
    const { data, error } = await supabase
      .from("hot_leads")
      .insert([leadData])
      .select("id")
      .single();

    if (error) {
      console.error("[POST /api/hot-leads] Supabase insert error:", error.code);
      return NextResponse.json(
        { error: "Unable to submit your request right now." },
        { status: 500 }
      );
    }

    return NextResponse.json(
      { success: true, id: data?.id },
      { status: 201 }
    );
  } catch (err) {
    console.error("[POST /api/hot-leads] Unexpected error:", err);
    return NextResponse.json(
      { error: "Unable to submit your request right now." },
      { status: 500 }
    );
  }
}
