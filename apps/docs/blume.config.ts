import { defineConfig } from "blume";
import { script } from "blume/analytics";
import { openapi } from "blume/reference";

// The Loglane docs: one quickstart that runs from a first event to a query, an alert
// and a dashboard; guides by what you do; a separate query reference; the API reference drawn from the api
// worker's own OpenAPI document (scripts/openapi.ts writes it before every build).
export default defineConfig({
  title: "Loglane",
  description: "Logs, traces and metrics on your own Cloudflare account. OpenTelemetry in, a query engine, traces, dashboards, alerts and an MCP server.",
  logo: { image: { light: "/logo-light.svg", dark: "/logo-dark.svg", alt: "Loglane" }, text: "", href: "/" },
  github: { owner: "coreplanelabs", repo: "loglane", branch: "main", dir: "apps/docs/docs" },
  theme: {
    // Fern, the app's green: its darker step on white, the brand itself on dark.
    accent: { light: "oklch(55.5% 0.163 41)", dark: "#ff7d47" },
    radius: "md",
    mode: "system",
    fonts: { display: "dm-sans", body: "dm-sans", mono: "jetbrains-mono" },
  },
  navigation: {
    tabs: [
      { label: "Guides", path: "/" },
      { label: "Query reference", path: "/query" },
      { label: "API reference", path: "/api" },
    ],
  },
  reference: [openapi({ spec: "./openapi.json", route: "/api", codeSamples: ["curl", "js", "python"] })],
  markdown: { imageZoom: true },
  // Whole URLs in the social tags, and a card for each page with its title and description, in the site's look.
  deployment: { site: "https://loglane.dev", base: "/docs" },
  seo: {
    og: {
      logo: "/logo-dark.svg",
      palette: { accent: "#ff7d47", background: "#0e0e12", foreground: "#f1f0f5", muted: "#b0afbb" },
      fonts: [{ name: "Instrument Sans", src: "../site/public/fonts/instrument-sans-latin-variable.woff2" }],
    },
  },
  // The site's own Plausible script (apps/site/src/layouts/Base.astro), so docs pages count under loglane.dev.
  // Not `plausible()`: that loads the older script.js, without this script's settings. It follows client-side navigation.
  analytics: [
    script({ src: "https://plausible.io/js/pa-ynOioJNVtExpgb4mN-Zk0.js", strategy: "async" }),
    script({
      content:
        "window.plausible=window.plausible||function(){(plausible.q=plausible.q||[]).push(arguments)},plausible.init=plausible.init||function(i){plausible.o=i||{}};plausible.init()",
    }),
  ],
  lastModified: "git",
  feedback: { comments: false },
});
