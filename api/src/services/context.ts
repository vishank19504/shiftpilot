import { randomUUID } from "node:crypto";
import { config } from "../config.js";
import type { Database } from "../db/index.js";
import { HttpError } from "../errors.js";
import { logger } from "../logger.js";
import type { SessionUser } from "../auth/session.js";

export interface Realtime {
  toLocation(locationId: string, event: string, payload: unknown): void;
  toUser(userId: string, event: string, payload: unknown): void;
}

export const silentRealtime: Realtime = { toLocation() {}, toUser() {} };

export interface AiClient {
  post<T>(path: string, body: unknown): Promise<T>;
  get<T>(path: string): Promise<T>;
}

export function httpAiClient(baseUrl = config.aiUrl, token = config.aiToken): AiClient {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${baseUrl}${path}`, {
        method,
        headers: { "content-type": "application/json", ...(token ? { "x-internal-token": token } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      logger.warn({ err, path }, "AI service unreachable");
      throw new HttpError(502, "The AI service is not reachable right now. Try again in a moment.");
    }
    if (!response.ok) {
      const text = await response.text();
      logger.warn({ status: response.status, path, text: text.slice(0, 300) }, "AI service error");
      throw new HttpError(502, "The AI service returned an error.");
    }
    return (await response.json()) as T;
  }
  return { post: (path, body) => call("POST", path, body), get: (path) => call("GET", path) };
}

export interface AppContext {
  db: Database;
  realtime: Realtime;
  ai: AiClient;
  audit(actor: SessionUser, action: string, entity: string, entityId: string, summary: string, before?: unknown, after?: unknown): Promise<void>;
  notify(userIds: string[], title: string, body: string): Promise<void>;
}

export function createContext(db: Database, realtime: Realtime = silentRealtime, ai: AiClient = httpAiClient()): AppContext {
  return {
    db,
    realtime,
    ai,
    async audit(actor, action, entity, entityId, summary, before = null, after = null) {
      await db.audit.insertOne({
        _id: randomUUID(),
        at: new Date().toISOString(),
        actorId: actor.id,
        actorName: actor.name,
        locationIds: actor.locationIds,
        action,
        entity,
        entityId,
        summary,
        before,
        after,
      });
    },
    async notify(userIds, title, body) {
      const recipients = [...new Set(userIds)];
      for (const userId of recipients) {
        const note = { _id: randomUUID(), userId, title, body, read: false, createdAt: new Date().toISOString() };
        await db.notifications.insertOne(note);
        realtime.toUser(userId, "notification", note);
      }
      await sendEmails(db, recipients, title, body);
    },
  };
}

async function sendEmails(db: Database, userIds: string[], subject: string, text: string) {
  if (!config.resendKey) return;
  const users = await db.users.find({ _id: { $in: userIds } });
  for (const user of users) {
    try {
      await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { authorization: `Bearer ${config.resendKey}`, "content-type": "application/json" },
        body: JSON.stringify({ from: config.emailFrom, to: user.email, subject: `ShiftPilot: ${subject}`, text }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (err) {
      logger.warn({ err }, "Email failed; the in-app notification was still saved");
    }
  }
}
