import { requireAuth } from "@/lib/jwt-auth";
import { NextRequest, NextResponse } from "next/server";
import { listRetellPhoneNumbers } from "@/lib/retell-api";
import { getOwnedPhoneNumbers } from "@/lib/tenant-ownership";

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if (auth.error) return auth.error;

  try {
    const ownedNumbers = await getOwnedPhoneNumbers(auth.payload);
    if (ownedNumbers !== null && ownedNumbers.size === 0) {
      return NextResponse.json([]);
    }

    const numbers = await listRetellPhoneNumbers({ skipCache: true });

    // Non-admin users only see their own phone numbers
    if (ownedNumbers !== null && Array.isArray(numbers)) {
      const scoped = numbers.filter(
        (n: any) => n?.phone_number && ownedNumbers.has(String(n.phone_number).trim())
      );
      return NextResponse.json(scoped);
    }

    return NextResponse.json(numbers);
  } catch (error: any) {
    console.error("[GET /api/retell/phone-numbers]", error);
    return NextResponse.json(
      { error: "Failed to fetch phone numbers" },
      { status: 500 }
    );
  }
}
