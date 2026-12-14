import { bearerRoute } from "@/lib/bearer";
import { runDailyJob } from "@/lib/cron/daily";
import { noStoreJson as json } from "@/lib/http";

/**
 * The daily job, the midnight close and the cleanup, called at 00:00 Malaysia
 * time by the Netlify scheduled function in `netlify/functions/daily.mts`
 * (backend.md §9). Netlify adds no credentials of its own, so the function sends
 * `CRON_SECRET` as a bearer key.
 */
export const POST = bearerRoute("CRON_SECRET", "Daily job failed", async () =>
  json(await runDailyJob(), 200),
);
