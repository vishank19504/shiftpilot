import cookieParser from "cookie-parser";
import { currentUser } from "./auth/session.js";
import cors from "cors";
import express from "express";
import { config } from "./config.js";
import { errorHandler } from "./errors.js";
import { aiRoutes } from "./routes/ai.js";
import { authRoutes } from "./routes/auth.js";
import { planningRoutes } from "./routes/planning.js";
import { scheduleRoutes } from "./routes/schedules.js";
import { swapRoutes } from "./routes/swaps.js";
import type { AppContext } from "./services/context.js";

export function createApp(ctx: AppContext) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(cors({ origin: config.webOrigin, credentials: true }));
  app.use(express.json({ limit: "1mb" }));
  app.use(cookieParser());
  app.use(currentUser((id) => ctx.db.users.findOne({ _id: id })));
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "same-origin");
    next();
  });

  app.get("/health", async (_req, res) => {
    let ai: unknown = { ok: false };
    try {
      ai = await ctx.ai.get("/health");
    } catch {
    }
    res.json({ ok: true, store: ctx.db.kind, ai });
  });

  const api = express.Router();
  api.use(authRoutes(ctx));
  api.use(planningRoutes(ctx));
  api.use(scheduleRoutes(ctx));
  api.use(swapRoutes(ctx));
  api.use(aiRoutes(ctx));
  app.use("/api/v1", api);

  app.use((_req, res) => res.status(404).json({ error: "Not found" }));
  app.use(errorHandler);
  return app;
}
