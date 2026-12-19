import type { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { InvalidTransition } from "./domain/swapMachine.js";
import { logger } from "./logger.js";

export class HttpError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
}

export const badRequest = (msg: string, details?: unknown) => new HttpError(400, msg, details);
export const notFound = (what = "Not found") => new HttpError(404, what);
export const forbidden = (msg = "You don't have permission to do that.") => new HttpError(403, msg);
export const conflict = (msg: string, details?: unknown) => new HttpError(409, msg, details);

export const asyncRoute =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) =>
    fn(req, res, next).catch(next);

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  if (err instanceof ZodError) {
    return res.status(400).json({ error: "Invalid request", details: err.flatten() });
  }
  if (err instanceof InvalidTransition) {
    return res.status(409).json({ error: err.message });
  }
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message, details: err.details });
  }
  logger.error({ err, path: req.path }, "Unhandled error");
  return res.status(500).json({ error: "Something went wrong on our side." });
}
