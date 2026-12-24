interface Env {
  CHECKOUT: { fetch(url: string, init: { method: string }): Promise<Response> };
}

/** Places a few orders every minute, so there are always recent traces: most go well, some do not. */
export default {
  async scheduled(_: unknown, { CHECKOUT }: Env) {
    for (let i = 0; i < 6; i++) {
      const chance = Math.random();
      const mode = chance < 0.15 ? "error" : chance < 0.3 ? "slow" : "ok";
      await CHECKOUT.fetch(`http://checkout/orders?mode=${mode}`, { method: "POST" });
    }
  },
};
