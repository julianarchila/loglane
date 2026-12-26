/** A Worker with no telemetry of its own: what Loglane knows of it comes from Cloudflare. */
export default {
  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    console.log("plain log", pathname);
    if (pathname === "/throw") throw new Error("nobody caught this");
    if (pathname === "/cpu") for (;;) Math.random();
    const response = await fetch("https://example.com/");
    return new Response(`ok ${response.status}\n`);
  },
};
