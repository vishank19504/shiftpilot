import { config } from "../config.js";
import type {
  AgentRun,
  AuditLog,
  Availability,
  ConstraintRule,
  Location,
  Notification,
  Schedule,
  Shift,
  ShiftTemplate,
  SwapRequest,
  User,
} from "../types.js";
import { connectMongo, MemoryCollection, MongoCollection, type Collection } from "./store.js";

export interface Database {
  users: Collection<User>;
  locations: Collection<Location>;
  availability: Collection<Availability>;
  templates: Collection<ShiftTemplate>;
  schedules: Collection<Schedule>;
  shifts: Collection<Shift>;
  swaps: Collection<SwapRequest>;
  audit: Collection<AuditLog>;
  notifications: Collection<Notification>;
  rules: Collection<ConstraintRule>;
  agentRuns: Collection<AgentRun>;
  kind: "memory" | "mongo";
  transactional: boolean;
  /** On a replica set, runs all writes in one transaction. Other stores rely on callers' rollback. */
  transaction<R>(fn: () => Promise<R>): Promise<R>;
}

const NAMES = ["users", "locations", "availability", "templates", "schedules", "shifts", "swaps",
  "audit", "notifications", "rules", "agentRuns"] as const;

export function memoryDatabase(): Database {
  const db = { kind: "memory", transactional: false, transaction: (fn: () => Promise<unknown>) => fn() } as Database;
  for (const name of NAMES) (db as unknown as Record<string, unknown>)[name] = new MemoryCollection();
  return db;
}

export async function createDatabase(uri = config.mongoUri): Promise<Database> {
  if (!uri) return memoryDatabase();
  const conn = await connectMongo(uri);
  const mongo = conn.db;
  const db = { kind: "mongo", transactional: conn.transactions, transaction: conn.transaction } as Database;
  for (const name of NAMES) (db as unknown as Record<string, unknown>)[name] = new MongoCollection(mongo, name);
  await mongo.collection("users").createIndex({ email: 1 }, { unique: true });
  await mongo.collection("shifts").createIndex({ scheduleId: 1 });
  await mongo.collection("shifts").createIndex({ assignedUserId: 1, date: 1 });
  await mongo.collection("schedules").createIndex({ locationId: 1, weekStart: 1 }, { unique: true });
  await mongo.collection("swaps").createIndex({ status: 1, locationId: 1 });
  await mongo.collection("audit").createIndex({ at: -1 });
  return db;
}
