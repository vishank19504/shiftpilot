"use client";

import { useSession } from "@/lib/session";

export function useLocationId(): string {
  const { user, locations } = useSession();
  return locations[0]?._id ?? user?.locationIds[0] ?? "";
}
