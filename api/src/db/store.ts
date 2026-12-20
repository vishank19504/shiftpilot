import { AsyncLocalStorage } from "node:async_hooks";
import { MongoClient, type ClientSession, type Db } from "mongodb";

// Collection calls in this request share its transaction session.
const currentSession = new AsyncLocalStorage<ClientSession>();
const sessionOptions = () => {
  const session = currentSession.getStore();
  return session ? { session } : {};
};

export type Filter = Record<string, unknown>;
export type Update<T> = { $set?: Partial<T>; $inc?: Partial<Record<keyof T, number>>; $push?: Partial<Record<keyof T, unknown>> };
export type FindOptions = { sort?: Record<string, 1 | -1>; limit?: number };

export interface Collection<T extends { _id: string }> {
  find(filter?: Filter, options?: FindOptions): Promise<T[]>;
  findOne(filter: Filter): Promise<T | null>;
  insertOne(doc: T): Promise<T>;
  insertMany(docs: T[]): Promise<void>;
  updateOne(filter: Filter, update: Update<T>): Promise<boolean>;
  updateMany(filter: Filter, update: Update<T>): Promise<number>;
  findOneAndUpdate(filter: Filter, update: Update<T>): Promise<T | null>;
  deleteMany(filter: Filter): Promise<number>;
  count(filter?: Filter): Promise<number>;
}

function matchesValue(actual: unknown, expected: unknown): boolean {
  if (expected !== null && typeof expected === "object" && !Array.isArray(expected)) {
    const ops = expected as Record<string, unknown>;
    return Object.entries(ops).every(([op, value]) => {
      switch (op) {
        case "$in": return (value as unknown[]).some((v) => matchesValue(actual, v));
        case "$nin": return !(value as unknown[]).some((v) => matchesValue(actual, v));
        case "$ne": return !matchesValue(actual, value);
        case "$gt": return (actual as number) > (value as number);
        case "$gte": return (actual as number) >= (value as number);
        case "$lt": return (actual as number) < (value as number);
        case "$lte": return (actual as number) <= (value as number);
        case "$exists": return (actual !== undefined) === value;
        default: throw new Error(`Unsupported operator ${op}`);
      }
    });
  }
  if (Array.isArray(actual) && !Array.isArray(expected)) return actual.includes(expected);
  return actual === expected;
}

export function matches(doc: Record<string, unknown>, filter: Filter): boolean {
  return Object.entries(filter).every(([key, expected]) => matchesValue(doc[key], expected));
}

function applyUpdate<T>(doc: T, update: Update<T>): T {
  const next = { ...doc } as Record<string, unknown>;
  Object.assign(next, update.$set ?? {});
  for (const [key, amount] of Object.entries(update.$inc ?? {})) {
    const current = (next[key] as number | undefined) ?? 0;
    next[key] = current + (amount as number);
  }
  for (const [key, value] of Object.entries(update.$push ?? {})) {
    const items = (next[key] as unknown[] | undefined) ?? [];
    next[key] = [...items, value];
  }
  return next as T;
}

const clone = <T>(value: T): T => structuredClone(value);

export class MemoryCollection<T extends { _id: string }> implements Collection<T> {
  private docs = new Map<string, T>();

  async find(filter: Filter = {}, options: FindOptions = {}): Promise<T[]> {
    let rows = [...this.docs.values()].filter((doc) => matches(doc as Record<string, unknown>, filter));
    if (options.sort) {
      const [[key, direction]] = Object.entries(options.sort);
      rows.sort((a, b) => {
        const left = (a as Record<string, never>)[key];
        const right = (b as Record<string, never>)[key];
        if (left < right) return -direction;
        if (left > right) return direction;
        return 0;
      });
    }
    if (options.limit) rows = rows.slice(0, options.limit);
    return rows.map(clone);
  }

  async findOne(filter: Filter): Promise<T | null> {
    for (const doc of this.docs.values()) {
      if (matches(doc as Record<string, unknown>, filter)) return clone(doc);
    }
    return null;
  }

  async insertOne(doc: T): Promise<T> {
    if (this.docs.has(doc._id)) throw new Error(`Duplicate _id ${doc._id}`);
    this.docs.set(doc._id, clone(doc));
    return clone(doc);
  }

  async insertMany(docs: T[]): Promise<void> {
    for (const doc of docs) await this.insertOne(doc);
  }

  async updateOne(filter: Filter, update: Update<T>): Promise<boolean> {
    return (await this.findOneAndUpdate(filter, update)) !== null;
  }

  async updateMany(filter: Filter, update: Update<T>): Promise<number> {
    let count = 0;
    for (const [id, doc] of this.docs) {
      if (matches(doc as Record<string, unknown>, filter)) {
        this.docs.set(id, applyUpdate(doc, update));
        count++;
      }
    }
    return count;
  }

  // No await between the check and the write, so this is atomic in Node's single thread.
  async findOneAndUpdate(filter: Filter, update: Update<T>): Promise<T | null> {
    for (const [id, doc] of this.docs) {
      if (!matches(doc as Record<string, unknown>, filter)) continue;
      const updated = applyUpdate(doc, update);
      this.docs.set(id, updated);
      return clone(updated);
    }
    return null;
  }

  async deleteMany(filter: Filter): Promise<number> {
    let count = 0;
    for (const [id, doc] of this.docs) {
      if (matches(doc as Record<string, unknown>, filter)) {
        this.docs.delete(id);
        count++;
      }
    }
    return count;
  }

  async count(filter: Filter = {}): Promise<number> {
    return (await this.find(filter)).length;
  }
}

export class MongoCollection<T extends { _id: string }> implements Collection<T> {
  constructor(private db: Db, private name: string) {}

  private get col() {
    return this.db.collection<T>(this.name);
  }

  async find(filter: Filter = {}, options: FindOptions = {}): Promise<T[]> {
    let cursor = this.col.find(filter as never, sessionOptions());
    if (options.sort) cursor = cursor.sort(options.sort);
    if (options.limit) cursor = cursor.limit(options.limit);
    return (await cursor.toArray()) as T[];
  }

  async findOne(filter: Filter): Promise<T | null> {
    return (await this.col.findOne(filter as never, sessionOptions())) as T | null;
  }

  async insertOne(doc: T): Promise<T> {
    await this.col.insertOne(doc as never, sessionOptions());
    return doc;
  }

  async insertMany(docs: T[]): Promise<void> {
    if (docs.length) await this.col.insertMany(docs as never, sessionOptions());
  }

  async updateOne(filter: Filter, update: Update<T>): Promise<boolean> {
    const result = await this.col.updateOne(filter as never, update as never, sessionOptions());
    return result.matchedCount > 0;
  }

  async updateMany(filter: Filter, update: Update<T>): Promise<number> {
    return (await this.col.updateMany(filter as never, update as never, sessionOptions())).modifiedCount;
  }

  async findOneAndUpdate(filter: Filter, update: Update<T>): Promise<T | null> {
    return (await this.col.findOneAndUpdate(filter as never, update as never, { returnDocument: "after", ...sessionOptions() })) as T | null;
  }

  async deleteMany(filter: Filter): Promise<number> {
    return (await this.col.deleteMany(filter as never, sessionOptions())).deletedCount;
  }

  async count(filter: Filter = {}): Promise<number> {
    return this.col.countDocuments(filter as never, sessionOptions());
  }
}

export interface MongoConnection {
  db: Db;
  transactions: boolean;
  transaction<R>(fn: () => Promise<R>): Promise<R>;
}

export async function connectMongo(uri: string): Promise<MongoConnection> {
  const client = new MongoClient(uri);
  await client.connect();
  const db = client.db();
  const hello = await db.admin().command({ hello: 1 });
  const transactions = Boolean(hello.setName);
  return {
    db,
    transactions,
    async transaction<R>(fn: () => Promise<R>): Promise<R> {
      if (!transactions || currentSession.getStore()) return fn();
      const session = client.startSession();
      try {
        let result!: R;
        await session.withTransaction(async () => {
          result = await currentSession.run(session, fn);
        });
        return result;
      } finally {
        await session.endSession();
      }
    },
  };
}
