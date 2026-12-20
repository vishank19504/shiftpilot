import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import { COOKIE, readSession } from "../auth/session.js";
import { config } from "../config.js";
import { logger } from "../logger.js";
import type { Realtime } from "./context.js";

function cookieValue(header: string | undefined, name: string): string | undefined {
  if (header === undefined) return undefined;
  for (const part of header.split(";")) {
    const [key, value] = part.trim().split("=");
    if (key === name) return value;
  }
  return undefined;
}

export function attachRealtime(server: HttpServer): Realtime {
  const io = new Server(server, { cors: { origin: config.webOrigin, credentials: true }, path: "/socket.io" });

  io.use((socket, next) => {
    const session = readSession(cookieValue(socket.handshake.headers.cookie, COOKIE));
    if (!session) return next(new Error("unauthorized"));
    socket.data.user = session;
    next();
  });

  io.on("connection", (socket) => {
    const user = socket.data.user;
    socket.join(`user:${user.id}`);
    for (const locationId of user.locationIds) socket.join(`location:${locationId}`);
    logger.debug({ user: user.id }, "socket connected");
  });

  return {
    toLocation: (locationId, event, payload) => io.to(`location:${locationId}`).emit(event, payload),
    toUser: (userId, event, payload) => io.to(`user:${userId}`).emit(event, payload),
  };
}
