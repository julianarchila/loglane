import { expect, test } from "bun:test";
import { breadcrumbTrail, sectionRoot } from "./breadcrumbs";

const labels = (path: string, named: Record<string, string> = {}) => breadcrumbTrail(path, named).map((crumb) => [crumb.label, crumb.to ?? null]);

test("a section root is one plain crumb with its icon", () => {
  const trail = breadcrumbTrail("/queries");
  expect(trail).toHaveLength(1);
  expect(trail[0]?.label).toBe("Queries");
  expect(trail[0]?.to).toBeUndefined();
  expect(trail[0]?.icon).toBe("i-lucide-bookmark");
});

test("ancestors link, the page is plain text", () => {
  expect(labels("/settings/api-keys")).toEqual([
    ["Settings", "/settings"],
    ["API keys", null],
  ]);
  expect(labels("/settings/tokens")).toEqual([
    ["Settings", "/settings"],
    ["Ingest tokens", null],
  ]);
});

test("a record crumb falls back until the page names it", () => {
  expect(labels("/settings/alert-rules/rule_1")).toEqual([
    ["Settings", "/settings"],
    ["Alert rules", "/settings/alert-rules"],
    ["Rule", null],
  ]);
  expect(labels("/settings/alert-rules/rule_1", { "/settings/alert-rules/rule_1": "High error rate" })).toEqual([
    ["Settings", "/settings"],
    ["Alert rules", "/settings/alert-rules"],
    ["High error rate", null],
  ]);
  expect(labels("/settings/alert-rules/new")).toEqual([
    ["Settings", "/settings"],
    ["Alert rules", "/settings/alert-rules"],
    ["New rule", null],
  ]);
});

test("services and datasets read their path segment", () => {
  expect(labels("/services/checkout%20api")).toEqual([
    ["Services", "/services"],
    ["checkout api", null],
  ]);
  expect(labels("/settings/datasets/prod")).toEqual([
    ["Settings", "/settings"],
    ["Datasets", "/settings/datasets"],
    ["prod", null],
  ]);
});

test("a trace belongs to Explorer", () => {
  expect(labels("/traces/0123456789abcdef")).toEqual([
    ["Explorer", "/explore"],
    ["Trace 01234567", null],
  ]);
});

test("incidents and status are their own sections, alert rules and heartbeats are settings", () => {
  expect(labels("/alerts")).toEqual([["Incidents", null]]);
  expect(labels("/settings/alert-rules")).toEqual([
    ["Settings", "/settings"],
    ["Alert rules", null],
  ]);
  expect(labels("/settings/heartbeats")).toEqual([
    ["Settings", "/settings"],
    ["Heartbeats", null],
  ]);
  expect(labels("/status")).toEqual([["Status", null]]);
  expect(labels("/alerts/incidents/inc_1", { "/alerts/incidents/inc_1": "Errors over 5%" })).toEqual([
    ["Incidents", "/alerts"],
    ["Errors over 5%", null],
  ]);
  expect(labels("/alerts/incidents/inc_1")).toEqual([
    ["Incidents", "/alerts"],
    ["Incident", null],
  ]);
});

test("query strings, trailing slashes and unknown sections", () => {
  expect(labels("/dashboards/d1/?x=1", { "/dashboards/d1": "Checkout" })).toEqual([
    ["Dashboards", "/dashboards"],
    ["Checkout", null],
  ]);
  expect(labels("/some-page")).toEqual([["Some Page", null]]);
  expect(labels("/")).toEqual([]);
});

test("a shared chart reads Chart › its title, with a fallback for a bad link", () => {
  expect(labels("/chart")).toEqual([
    ["Chart", null],
    ["Shared chart", null],
  ]);
  expect(labels("/chart", { "/chart": "p95 latency of api" })).toEqual([
    ["Chart", null],
    ["p95 latency of api", null],
  ]);
  expect(breadcrumbTrail("/chart?c=abc")[0]?.icon).toBe("i-lucide-chart-line");
});

test("the first crumb's root is its section's, except a page with no list behind it", () => {
  expect(sectionRoot("/explore")).toBe("/explore");
  expect(sectionRoot("/traces/abc")).toBe("/explore");
  expect(sectionRoot("/settings/tokens")).toBe("/settings");
  expect(sectionRoot("/chart")).toBeUndefined();
});

test("a conversation sits under its list, in Agents", () => {
  expect(labels("/agents/conversations/thread", { "/agents/conversations/thread": "conv_1" })).toEqual([
    ["Agents", "/agents"],
    ["Conversations", "/agents/conversations"],
    ["conv_1", null],
  ]);
});
