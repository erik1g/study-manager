// Makes new push keys (VAPID) for this installation, for when the old private
// key may have leaked. Every device must turn notifications on again:
// `docker compose exec server node --import tsx src/cli/rotate-push-keys.ts`
import { loadConfig } from "../config.ts";
import { createDb } from "../db/client.ts";
import { pushOf } from "../domain/push.ts";

const config = loadConfig();
const { db, client } = createDb(config.DATABASE_URL);
const { publicKey } = await pushOf(db, { siteUrl: config.SITE_URL }).rotateKeys();
console.log(`\nNew push keys made (public key ${publicKey.slice(0, 12)}…).\nAll devices were removed; people turn notifications on again in the app.\n`);
await client.end();
