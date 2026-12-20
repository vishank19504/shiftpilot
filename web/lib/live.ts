"use client";

import { useEffect, useRef } from "react";
import { io, type Socket } from "socket.io-client";

let socket: Socket | null = null;

function getSocket(): Socket {
  if (!socket) {
    const url = process.env.NEXT_PUBLIC_SOCKET_URL || `${window.location.protocol}//${window.location.hostname}:4000`;
    socket = io(url, { withCredentials: true, transports: ["websocket"] });
  }
  return socket;
}

export function resetLive() {
  socket?.disconnect();
  socket = null;
}

export function useLive(events: string[], onEvent: (event: string, payload: unknown) => void) {
  const handler = useRef(onEvent);
  handler.current = onEvent;
  const key = events.join(",");

  useEffect(() => {
    const connection = getSocket();
    const listeners = key.split(",").map((event) => {
      const listener = (payload: unknown) => handler.current(event, payload);
      connection.on(event, listener);
      return [event, listener] as const;
    });
    return () => {
      for (const [event, listener] of listeners) {
        connection.off(event, listener);
      }
    };
  }, [key]);
}
