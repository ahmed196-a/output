import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { rateLimit } from "@/lib/rate-limit";
import { getClientIp } from "@/lib/request-ip";
import { z } from "zod";

const CHAT_COOKIE_NAME = "ca_chat_sid";

const chatbotSchema = z.object({
  message: z
    .string()
    .trim()
    .min(1, "Message is required.")
    .max(1000, "Message is too long (max 1000 characters)."),
});

function getChatSigningSecret(): string {
  return process.env.AUTH_JWT_SECRET || "";
}

function signChatId(chatId: string): string {
  const sig = crypto
    .createHmac("sha256", getChatSigningSecret())
    .update(chatId)
    .digest("hex");
  return `${chatId}.${sig}`;
}

function verifySignedChatCookie(cookieVal: string | undefined): string | null {
  if (!cookieVal) return null;
  const idx = cookieVal.lastIndexOf(".");
  if (idx <= 0) return null;
  const chatId = cookieVal.slice(0, idx);
  const sigHex = cookieVal.slice(idx + 1);
  if (!/^chat_[a-zA-Z0-9_-]{4,128}$/.test(chatId)) return null;

  const expectedHex = crypto
    .createHmac("sha256", getChatSigningSecret())
    .update(chatId)
    .digest("hex");

  const a = Buffer.from(sigHex, "utf8");
  const b = Buffer.from(expectedHex, "utf8");
  if (a.length !== b.length) return null;
  return crypto.timingSafeEqual(a, b) ? chatId : null;
}

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);
  const limitResult = await rateLimit(`chatbot:${ip}`, 20, 60000);
  if (!limitResult.success) {
    return NextResponse.json(
      { error: "Too many messages. Please wait a moment." },
      { status: 429 }
    );
  }

  try {
    const body = await req.json().catch(() => ({}));
    const validation = chatbotSchema.safeParse(body);
    if (!validation.success) {
      return NextResponse.json(
        { error: validation.error.errors[0]?.message || "Invalid message." },
        { status: 400 }
      );
    }

    const apiKey = process.env.RETELL_API_KEY;
    const agentId = process.env.RETELL_CHAT_AGENT_ID;
    const baseUrl = process.env.RETELL_BASE_URL || "https://api.retellai.com";

    if (!apiKey || !agentId || !getChatSigningSecret()) {
      console.error("[/api/chatbot] Chatbot service is not configured.");
      return NextResponse.json(
        { error: "Chatbot service is not configured." },
        { status: 500 }
      );
    }

    // L-1: Only reuse a chat_id bound to an HMAC-signed HttpOnly cookie (never trust client-supplied chatId)
    let activeChatId = verifySignedChatCookie(req.cookies.get(CHAT_COOKIE_NAME)?.value);
    let createdNewSession = false;

    if (!activeChatId) {
      const createChatRes = await fetch(`${baseUrl}/create-chat`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ agent_id: agentId }),
      });

      if (!createChatRes.ok) {
        console.error(`[/api/chatbot] Retell create-chat failed (${createChatRes.status})`);
        return NextResponse.json(
          {
            error: "Failed to initialize chat session",
            output:
              "I'm having trouble starting our chat session right now. Please try again shortly.",
          },
          { status: 500 }
        );
      }

      const createChatData = await createChatRes.json();
      activeChatId = createChatData.chat_id || createChatData.id || null;

      if (!activeChatId || !/^chat_[a-zA-Z0-9_-]{4,128}$/.test(activeChatId)) {
        return NextResponse.json(
          {
            error: "Failed to create chat session",
            output: "Chat session creation failed. Please try again shortly.",
          },
          { status: 500 }
        );
      }
      createdNewSession = true;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 25000);

    const completionRes = await fetch(`${baseUrl}/create-chat-completion`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        chat_id: activeChatId,
        content: validation.data.message,
      }),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (!completionRes.ok) {
      console.error(`[/api/chatbot] Retell completion failed (${completionRes.status})`);
      return NextResponse.json(
        {
          error: "Chat completion error",
          output:
            "I'm having trouble retrieving a response right now. Please try again or reach out to us at support@callautomate.ai",
        },
        { status: 500 }
      );
    }

    const completionData = await completionRes.json();

    let outputText = "";
    if (Array.isArray(completionData.messages) && completionData.messages.length > 0) {
      const agentMsgs = completionData.messages.filter((m: any) => m.role === "agent");
      outputText =
        agentMsgs.length > 0
          ? agentMsgs[agentMsgs.length - 1].content || ""
          : completionData.messages[0].content || "";
    } else if (typeof completionData === "string") {
      outputText = completionData;
    } else if (completionData?.output) {
      outputText =
        typeof completionData.output === "string"
          ? completionData.output
          : JSON.stringify(completionData.output);
    } else if (completionData?.content) {
      outputText = completionData.content;
    }

    if (!outputText) {
      outputText = "Thank you for reaching out! How else can I assist you with CallAutomate?";
    }

    const response = NextResponse.json({
      success: true,
      output: outputText,
    });

    if (createdNewSession) {
      response.cookies.set(CHAT_COOKIE_NAME, signChatId(activeChatId), {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/api/chatbot",
        maxAge: 60 * 60 * 2, // 2 hours
      });
    }

    return response;
  } catch (err: any) {
    console.error("[/api/chatbot] Error:", err?.name || "UnknownError");
    return NextResponse.json(
      {
        error: "Unable to process chat message.",
        output: "Something went wrong. Please try again shortly.",
      },
      { status: 500 }
    );
  }
}
