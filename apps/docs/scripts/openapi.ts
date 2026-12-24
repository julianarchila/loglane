// Writes the API's OpenAPI document to openapi.json, for the API reference tab. The document is the one a
// deployment serves at /api/openapi.json, drawn from the api worker's routes, so the reference never drifts.
import { writeFile } from "node:fs/promises";
import { app } from "../../api/src/app";

const response = await app.request("/api/openapi.json", {}, {});
if (!response.ok) throw new Error(`The api worker answered ${response.status} for /api/openapi.json`);
const doc = (await response.json()) as { servers?: unknown };
// A deployment serves the API on its own domain: the reference shows a placeholder for it.
doc.servers = [{ url: "https://console.loglane.dev", description: "Loglane. On your own deployment, use your domain." }];
await writeFile(new URL("../openapi.json", import.meta.url), `${JSON.stringify(doc, null, 2)}\n`);
