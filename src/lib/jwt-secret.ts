const rawSecret = process.env.AUTH_JWT_SECRET;
if (!rawSecret || rawSecret.length < 32) {
  throw new Error(
    "CRITICAL: AUTH_JWT_SECRET environment variable must be set and at least 32 characters long."
  );
}

export const JWT_SECRET = new TextEncoder().encode(rawSecret);
