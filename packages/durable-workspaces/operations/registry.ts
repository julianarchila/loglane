// The operations each domain of a DurableWorkspace exposes over RPC, by getter name:
// `getWorkspaceStub(env, id).dashboards.createDashboard(…)`. Kept apart from do.ts (which needs the
// Workers runtime) so tests can build a fake object from the same lists.
import * as ai from "./ai";
import * as alerts from "./alerts";
import * as dashboards from "./dashboards";
import * as datasets from "./datasets";
import * as endpoints from "./endpoints";
import * as issues from "./issues";
import * as markers from "./markers";
import * as mcpClients from "./mcp-clients";
import * as savedQueries from "./saved-queries";
import * as shares from "./shares";
import * as snapshots from "./snapshots";

export const SAVED_QUERY_OPERATIONS = ["listSavedQueries", "getSavedQuery", "createSavedQuery", "updateSavedQuery", "deleteSavedQuery"] as const;
export const DASHBOARD_OPERATIONS = ["listDashboards", "getDashboard", "createDashboard", "updateDashboard", "deleteDashboard"] as const;
export const DATASET_OPERATIONS = ["listDatasets", "getDataset", "createDataset", "ensureDataset", "updateDataset", "deleteDataset"] as const;
export const ALERT_OPERATIONS = [
  "listRules",
  "getRule",
  "createRule",
  "updateRule",
  "deleteRule",
  "listIncidents",
  "getIncident",
  "listIncidentEvents",
  "listOpenIncidentsFor",
  "addIncidentEvent",
  "openIncident",
  "updateIncident",
  "acknowledgeIncident",
  "resolveIncident",
  "resolveIncidentByHand",
  "recordDelivery",
  "listDestinations",
  "getDestination",
  "readDestinationSecret",
  "createDestination",
  "updateDestination",
  "deleteDestination",
  "listHeartbeats",
  "getHeartbeat",
  "createHeartbeat",
  "updateHeartbeat",
  "deleteHeartbeat",
] as const;
export const ENDPOINT_OPERATIONS = ["listEndpoints", "getEndpoint", "createEndpoint", "updateEndpoint", "deleteEndpoint"] as const;
export const ISSUE_OPERATIONS = ["recordIssueOccurrences", "listIssues", "getIssue", "listIssueServices", "updateIssueStatus"] as const;
export const SHARE_OPERATIONS = ["listShares", "createShare", "rotateShare", "setShareExpiry", "revokeShare", "resolveShare", "touchShare"] as const;
export const SNAPSHOT_OPERATIONS = ["recordSnapshot", "listSnapshots", "updateSnapshot", "revokeSnapshot", "resolveSnapshot", "touchSnapshot"] as const;
export const MARKER_OPERATIONS = ["listMarkers", "getMarker", "previousMarker", "createMarker", "updateMarker", "deleteMarker"] as const;
export const AI_OPERATIONS = ["createAiScore", "listAiScores", "listAiRatedDown", "summarizeAiScores", "deleteAiScore", "listAiPrices", "setAiPrice", "deleteAiPrice"] as const;
export const MCP_CLIENT_OPERATIONS = ["recordMcpInitialize", "recordMcpActivity", "listMcpClients"] as const;

export const WORKSPACE_OPERATIONS = {
  savedQueries: { module: savedQueries, names: SAVED_QUERY_OPERATIONS },
  dashboards: { module: dashboards, names: DASHBOARD_OPERATIONS },
  datasets: { module: datasets, names: DATASET_OPERATIONS },
  alerts: { module: alerts, names: ALERT_OPERATIONS },
  endpoints: { module: endpoints, names: ENDPOINT_OPERATIONS },
  issues: { module: issues, names: ISSUE_OPERATIONS },
  shares: { module: shares, names: SHARE_OPERATIONS },
  snapshots: { module: snapshots, names: SNAPSHOT_OPERATIONS },
  markers: { module: markers, names: MARKER_OPERATIONS },
  ai: { module: ai, names: AI_OPERATIONS },
  mcpClients: { module: mcpClients, names: MCP_CLIENT_OPERATIONS },
} as const;
