import { NextRequest, NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import nodemailer from "nodemailer";
import { rateLimit } from "@/lib/rate-limit";
import { getClientIp } from "@/lib/request-ip";
import { getAppBaseUrl } from "@/utils/url-helper";
import { z } from "zod";

const VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

function escapeHtml(str: string): string {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const registerSchema = z.object({
  full_name: z.string().min(1, "Name is required").max(100, "Name is too long").trim(),
  email: z.string().email("Invalid email format").max(255, "Email is too long").toLowerCase().trim(),
  password: z.string().min(8, "Password must be at least 8 characters").max(72, "Password is too long"),
  plan_id: z.string().max(100).optional(),
  plan_name: z.string().max(100).optional(),
  stripe_session_id: z.string().max(255).optional(),
});

async function sendVerificationEmail(
  req: NextRequest,
  toEmail: string,
  fullName: string,
  token: string
): Promise<boolean> {
  const smtpHost = process.env.SMTP_HOST;
  const smtpPort = Number(process.env.SMTP_PORT || "587");
  const smtpUser = process.env.SMTP_USER || "support@callautomate.ai";
  const smtpPass = process.env.SMTP_PASS;

  if (!smtpHost || !smtpPass) {
    console.warn("[/api/register] SMTP not configured; verification email not sent.");
    return false;
  }

  const transporter = nodemailer.createTransport({
    host: smtpHost,
    port: smtpPort,
    secure: smtpPort === 465,
    auth: { user: smtpUser, pass: smtpPass },
    tls: { rejectUnauthorized: true },
  });

  const baseUrl = getAppBaseUrl(req);
  const verificationLink = `${baseUrl}/auth/verify-email?token=${encodeURIComponent(token)}`;
  const safeName = escapeHtml(fullName || "Customer");

  await transporter.sendMail({
    from: `"CallAutomate Support" <${smtpUser}>`,
    to: toEmail,
    subject: "Verify Your CallAutomate Email to Activate Your Free Trial",
    text: `Hello ${fullName || "Customer"},\n\nPlease verify your email address within 24 hours to activate your CallAutomate account and 30-day free trial:\n\n${verificationLink}\n\nIf you did not sign up, you can safely ignore this email.`,
    html: `<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px;">
      <h2>Hello ${safeName},</h2>
      <p>Please verify your email address within <strong>24 hours</strong> to activate your CallAutomate account and 30-day free trial:</p>
      <p><a href="${verificationLink}" style="display:inline-block;padding:12px 24px;background:#06b6d4;color:#0f172a;font-weight:bold;text-decoration:none;border-radius:8px;">Verify Email Address</a></p>
      <p style="font-size:12px;color:#64748b;">Or copy this link: ${escapeHtml(verificationLink)}</p>
    </div>`,
  });

  return true;
}

export async function POST(req: NextRequest) {
  const n8nWebhookUrl = process.env.N8N_WEBHOOK_URL;
  const ip = getClientIp(req);
  const limitResult = await rateLimit(`register:${ip}`, 5, 60000);

  if (!limitResult.success) {
    const retryAfter = Math.ceil((limitResult.resetTime - Date.now()) / 1000);
    return new NextResponse(
      JSON.stringify({ message: "Too many registration attempts. Please try again later." }),
      {
        status: 429,
        headers: {
          "Content-Type": "application/json",
          "Retry-After": String(retryAfter),
        },
      }
    );
  }

  try {
    const body = await req.json().catch(() => ({}));

    const validation = registerSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json(
        { message: validation.error.errors[0]?.message ?? "Invalid request body." },
        { status: 400 }
      );
    }

    const { full_name, email, password, plan_id, plan_name, stripe_session_id } = validation.data;
    const isFreeTrial =
      plan_id === "free_trial" ||
      plan_name === "free_trial" ||
      (!stripe_session_id && !plan_id && !plan_name);

    const password_hash = await bcrypt.hash(password, 12);

    // Free-trial registration (or when n8n webhook is not configured): register directly in Supabase
    // H-6: Free-trial users start UNVERIFIED and receive trial minutes ONLY after email verification.
    if (isFreeTrial || !n8nWebhookUrl) {
      const { createServerSupabaseClient } = await import("@/lib/supabase-server");
      const supabase = createServerSupabaseClient();

      // Exact normalized email check (no ILIKE wildcards)
      const { data: existingUser } = await supabase
        .from("users")
        .select("id")
        .eq("email", email)
        .maybeSingle();

      if (existingUser) {
        return NextResponse.json(
          { message: "An account with this email already exists." },
          { status: 400 }
        );
      }

      const verificationToken = crypto.randomUUID();
      const verificationExpiresAt = new Date(Date.now() + VERIFICATION_TTL_MS).toISOString();

      const { data: newUser, error: createUserError } = await supabase
        .from("users")
        .insert({
          email,
          full_name,
          password_hash,
          role: "owner",
          is_active: true,
          is_email_verified: false,
          email_verification_token: verificationToken,
          email_verification_expires_at: verificationExpiresAt,
          token_version: 1,
        })
        .select("id, email")
        .single();

      if (createUserError || !newUser) {
        console.error("[/api/register] Direct Supabase user creation error:", createUserError?.code);
        return NextResponse.json(
          { message: "Failed to create user account." },
          { status: 500 }
        );
      }

      try {
        await sendVerificationEmail(req, email, full_name, verificationToken);
      } catch (mailErr) {
        console.error("[/api/register] Failed to send verification email:", mailErr);
      }

      return NextResponse.json({
        success: true,
        requiresVerification: true,
        message: "Account created! Please check your email to verify your address and activate your 30-day free trial.",
      });
    }

    const n8nWebhookSecret = process.env.N8N_WEBHOOK_SECRET;
    if (!n8nWebhookSecret) {
      console.error("[/api/register] N8N_WEBHOOK_SECRET is not configured.");
      return NextResponse.json({ message: "Server misconfiguration." }, { status: 500 });
    }

    const n8nRes = await fetch(n8nWebhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${n8nWebhookSecret}`,
      },
      body: JSON.stringify({
        full_name,
        email,
        password_hash,
        plan_id,
        plan_name,
        stripe_session_id,
      }),
    });

    const data = await n8nRes.json().catch(() => ({}));

    if (!n8nRes.ok) {
      return NextResponse.json(
        { message: data?.message ?? "Registration failed." },
        { status: n8nRes.status }
      );
    }

    return NextResponse.json(data);
  } catch (err) {
    console.error("[/api/register]", err);
    return NextResponse.json({ message: "Internal server error." }, { status: 500 });
  }
}
