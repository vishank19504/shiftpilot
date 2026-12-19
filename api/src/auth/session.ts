import bcrypt from "bcryptjs";
import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { config } from "../config.js";
import { forbidden, HttpError } from "../errors.js";
import type { PublicUser, Role, User } from "../types.js";

export const COOKIE = "sp_session";
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export interface SessionUser {
  id: string;
  role: Role;
  name: string;
  locationIds: string[];
}

declare module "express-serve-static-core" {
  interface Request {
    user?: SessionUser;
    sessionRevoked?: boolean;
  }
}

export const hashPassword = (plain: string) => bcrypt.hash(plain, 10);
export const checkPassword = (plain: string, hash: string) => bcrypt.compare(plain, hash);

export function signSession(user: User): string {
  const payload: SessionUser = { id: user._id, role: user.role, name: user.name, locationIds: user.locationIds };
  return jwt.sign(payload, config.jwtSecret, { expiresIn: "7d" });
}

export function readSession(token: string | undefined): SessionUser | null {
  if (!token) return null;
  try {
    const { id, role, name, locationIds } = jwt.verify(token, config.jwtSecret) as SessionUser;
    return { id, role, name, locationIds };
  } catch {
    return null;
  }
}

export function setSessionCookie(res: Response, token: string) {
  res.cookie(COOKIE, token, {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: "lax",
    maxAge: MAX_AGE_MS,
    path: "/",
  });
}

export function publicUser(user: User): PublicUser {
  const { passwordHash: _omit, ...rest } = user;
  return rest;
}

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  if (req.user) return next();
  if (req.sessionRevoked) return next(new HttpError(401, "Please sign in again."));
  const session = readSession(req.cookies?.[COOKIE]);
  if (!session) return next(new HttpError(401, "Please sign in."));
  req.user = session;
  next();
}

// Reload team membership and permissions on every request so access changes take effect immediately.
export function currentUser(loadUser: (id: string) => Promise<{ _id: string; name: string; role: Role; locationIds: string[] } | null>) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    const session = readSession(req.cookies?.[COOKIE]);
    if (!session) return next();
    try {
      const user = await loadUser(session.id);
      if (!user) req.sessionRevoked = true;
      else req.user = { id: user._id, name: user.name, role: user.role, locationIds: user.locationIds };
      next();
    } catch (err) {
      next(err);
    }
  };
}

export const requireRole =
  (...roles: Role[]) =>
  (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) return next(forbidden());
    next();
  };

export function canManage(user: SessionUser, locationId: string): boolean {
  return user.role === "admin" || (user.role === "manager" && user.locationIds.includes(locationId));
}

export function assertCanManage(user: SessionUser | undefined, locationId: string) {
  if (!user || !canManage(user, locationId)) throw forbidden("You don't manage this location.");
}

export function assertMember(user: SessionUser | undefined, locationId: string) {
  if (!user || (user.role !== "admin" && !user.locationIds.includes(locationId))) {
    throw forbidden("You're not part of this location.");
  }
}

// Small in-memory limiter for failed sign-ins: 10 failures per minute for
// one email from one IP, then a short lockout. Successful sign-ins clear it.
const failures = new Map<string, number[]>();
const WINDOW_MS = 60_000;
const MAX_FAILURES = 10;

export function tooManyFailures(key: string): boolean {
  const recent = (failures.get(key) ?? []).filter((t) => Date.now() - t < WINDOW_MS);
  if (recent.length) failures.set(key, recent);
  else failures.delete(key);
  return recent.length >= MAX_FAILURES;
}

export function recordFailure(key: string) {
  if (failures.size > 10_000) {
    const now = Date.now();
    for (const [k, times] of failures) if (times.every((t) => now - t >= WINDOW_MS)) failures.delete(k);
  }
  failures.set(key, [...(failures.get(key) ?? []), Date.now()]);
}

export function clearFailures(key: string) {
  failures.delete(key);
}
