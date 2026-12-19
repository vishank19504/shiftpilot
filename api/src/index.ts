import { createServer } from "node:http";
import { createApp } from "./app.js";
import { config } from "./config.js";
import { createDatabase } from "./db/index.js";
import { logger } from "./logger.js";
import { expireSwaps } from "./routes/swaps.js";
import { createContext, httpAiClient, type Realtime } from "./services/context.js";
import { attachRealtime } from "./services/realtime.js";
import { seedDemo, setUpDemoWeek } from "./seed.js";

async function main() {
  const db = await createDatabase();
  let realtime: Realtime = { toLocation() {}, toUser() {} };
  const ctx = createContext(db, { toLocation: (...a) => realtime.toLocation(...a), toUser: (...a) => realtime.toUser(...a) }, httpAiClient());
  const server = createServer(createApp(ctx));
  realtime = attachRealtime(server);

  server.listen(config.port, () => logger.info(`ShiftPilot API on http://localhost:${config.port} (store: ${db.kind}${db.kind === "mongo" ? `, transactions: ${db.transactional ? "on" : "off (not a replica set)"}` : ""})`));

  if (config.seedDemo && (await db.users.count()) === 0) {
    await seedDemo(ctx);
    setUpDemoWeek(ctx).catch((err) => logger.warn({ err }, "Demo week setup failed; generate it from the app instead"));
  }

  setInterval(() => expireSwaps(ctx).catch((err) => logger.warn({ err }, "expire job failed")), 60_000);
}

main().catch((err) => {
  logger.error(err);
  process.exit(1);
});
