function env(name: string, fallback: string): string {
  return process.env[name] ?? fallback;
}

export const config = {
  port: Number(env("PORT", "4000")),
  webOrigin: env("WEB_ORIGIN", "http://localhost:3000"),
  jwtSecret: env("JWT_SECRET", "dev-only-secret-change-me"),
  cookieSecure: env("COOKIE_SECURE", "false") === "true",
  mongoUri: process.env.MONGODB_URI, // unset = in-memory store (demo and tests)
  aiUrl: env("AI_URL", "http://localhost:8000"),
  aiToken: process.env.AI_INTERNAL_TOKEN,
  timeZone: env("TZ_NAME", "America/Los_Angeles"),
  resendKey: process.env.RESEND_API_KEY,
  emailFrom: env("EMAIL_FROM", "ShiftPilot <noreply@shiftpilot.dev>"),
  seedDemo: env("SEED_DEMO", "true") === "true",
};

if (process.env.NODE_ENV === "production" && config.jwtSecret === "dev-only-secret-change-me") {
  throw new Error("Set JWT_SECRET in production.");
}
