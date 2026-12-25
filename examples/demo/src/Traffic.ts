import { minute, requestsOf } from "./traffic/send.ts";

interface Fetcher {
  fetch(url: string, init?: RequestInit): Promise<Response>;
}
interface Env {
  LOGLANE: Fetcher;
  LOGLANE_TOKEN: string;
}

/** Makes up a minute of a bigger shop, every minute: 15 services and the AI agents that work on them. */
export default {
  async scheduled({ scheduledTime }: { scheduledTime: number }, env: Env) {
    const period = minute(Math.floor(scheduledTime / 60_000) * 60_000 - 60_000, { readings: true });
    const requests = requestsOf(period, undefined, async (path, headers, body) => {
      const response = await env.LOGLANE.fetch(`http://loglane${path}`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json", "x-loglane-token": `lli_${env.LOGLANE_TOKEN}` },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`${path} answered ${response.status}: ${(await response.text()).slice(0, 200)}`);
    });
    const failed = (await Promise.allSettled(requests.map((request) => request.run()))).filter((result) => result.status === "rejected");
    if (failed.length)
      throw new AggregateError(
        failed.map((result) => result.reason),
        `${failed.length} of ${requests.length} requests failed`,
      );
  },
};
