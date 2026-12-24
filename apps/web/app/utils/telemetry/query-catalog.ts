import { DatabaseIcon, LayersIcon } from "~/utils/icons";
import { SQL_SUGGESTIONS, type SqlSuggestion } from "~/utils/telemetry/sql";
import { SUGGESTED_QUERIES, type SuggestedQuery } from "~/utils/telemetry/suggested-queries";
import { AI_SERVICES } from "./catalog/ai";
import { API_SERVICES } from "./catalog/apis";
import { MORE_AWS_SERVICES } from "./catalog/aws";
import { CATALOG_GROUPS, type CatalogService } from "./catalog/builders";
import { AWS_SERVICES, AZURE_SERVICES, CLOUDFLARE_SERVICES, GOOGLE_SERVICES } from "./catalog/cloud";
import { CLOUDFLARE_BINDING_SERVICES } from "./catalog/cloudflare";
import { CORE_SERVICES } from "./catalog/core";
import { CACHE_SERVICES, DATABASE_SERVICES } from "./catalog/databases";
import { FRAMEWORK_SERVICES, LANGUAGE_SERVICES, PLATFORM_SERVICES } from "./catalog/frameworks";
import { QUEUE_SERVICES, SEARCH_SERVICES } from "./catalog/messaging";

export { CATALOG_GROUPS, type CatalogGroup, type CatalogService } from "./catalog/builders";

// Every suggested query, by the service whose spans it reads: Redis, DynamoDB, Kafka, Cloudflare Workers, OpenAI…
// The services are defined by category in ./catalog; this puts them in the order of the list's headings, each
// heading's services in the order their files give them.

const GENERAL: CatalogService = { id: "general", name: "All telemetry", group: "Overview", icon: LayersIcon, queries: SUGGESTED_QUERIES };

const ALL: CatalogService[] = [
  ...CORE_SERVICES,
  ...DATABASE_SERVICES,
  ...CACHE_SERVICES,
  ...SEARCH_SERVICES,
  ...QUEUE_SERVICES,
  ...AWS_SERVICES,
  ...MORE_AWS_SERVICES,
  ...GOOGLE_SERVICES,
  ...AZURE_SERVICES,
  ...CLOUDFLARE_SERVICES,
  ...CLOUDFLARE_BINDING_SERVICES,
  ...AI_SERVICES,
  ...FRAMEWORK_SERVICES,
  ...LANGUAGE_SERVICES,
  ...PLATFORM_SERVICES,
  ...API_SERVICES,
];

export const QUERY_CATALOG: CatalogService[] = [GENERAL, ...CATALOG_GROUPS.flatMap((group) => ALL.filter((entry) => entry.group === group))];

// The catalog in the Explorer's SQL mode, where each query opens as SQL (suggestion-sql.ts): the same, and what only SQL can ask.
export type SqlCatalogService = Omit<CatalogService, "queries"> & { queries: Array<SuggestedQuery | SqlSuggestion> };
const ONLY_SQL: SqlCatalogService = { id: "sql", name: "Joins and windows", group: "Overview", icon: DatabaseIcon, keywords: ["sql"], queries: SQL_SUGGESTIONS };
// Its results are a table, so a description leaves out what one does on the builder's charts and lists.
const forTable = (query: SuggestedQuery): SuggestedQuery => ({ ...query, description: query.description.replace(/ (?:Drag|Open one)\b[^.]*\./, "") });
const [general, ...services] = QUERY_CATALOG.map((service) => ({ ...service, queries: service.queries.map(forTable) }));
export const SQL_CATALOG: SqlCatalogService[] = [...(general ? [general] : []), ONLY_SQL, ...services];
export const FEATURED_SQL_QUERIES = SUGGESTED_QUERIES.slice(0, 6).map(forTable);

export const FEATURED_QUERIES = SUGGESTED_QUERIES.slice(0, 6);
export const CATALOG_QUERY_COUNT = QUERY_CATALOG.reduce((total, entry) => total + entry.queries.length, 0);

// The services the search names: by their name, a keyword ("aws" finds DynamoDB and SQS, "queue" Kafka), or the
// heading they sit under ("frameworks").
export function searchCatalog(search: string, catalog: SqlCatalogService[] = QUERY_CATALOG): SqlCatalogService[] {
  const needle = search.trim().toLowerCase();
  if (!needle) return catalog;
  return catalog.filter(
    (entry) => entry.name.toLowerCase().includes(needle) || entry.group.toLowerCase().includes(needle) || entry.keywords?.some((keyword) => keyword.startsWith(needle)),
  );
}
