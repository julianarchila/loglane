/** Groups Loglane's resources, so they never collide with those of the app that deploys it. */
export const NAMESPACE = "Loglane";

/** The logical ids of the ingest Worker and its token. Changing one breaks the stacks that refer to it. */
export const ID = { ingest: "LoglaneIngest", ingestToken: "LoglaneIngestToken" } as const;

export const INGEST_PREFIX = "lli_";
