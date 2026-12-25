/** Groups Loglane's resources, so they never collide with those of the app that deploys it. */
export const NAMESPACE = "Loglane";

/** The logical ids of the ingest Worker and its token. Changing one breaks the apps that refer to it. */
export const ID = { ingest: "LoglaneIngest", ingestToken: "LoglaneIngestToken" } as const;

/** For `Cloudflare.Worker.ref`: the Worker that takes telemetry in. */
export const INGEST = `${NAMESPACE}/${ID.ingest}`;
/** For `Alchemy.Random.ref`: what the ingest token is made from. */
export const INGEST_TOKEN = `${NAMESPACE}/${ID.ingestToken}`;

export const INGEST_PREFIX = "lli_";
