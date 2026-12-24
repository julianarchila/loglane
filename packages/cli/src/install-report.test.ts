import { expect, mock, test } from "bun:test";
import { continuedInstallId, reportInstall, reportsInstalls } from "./install-report";

const report = { installId: "7d0f3c1e-52c4-4d0e-9a51-0c6f2f3b8a11", command: "install", outcome: "completed", version: "0.1.0" } as const;

test("a report holds the documented fields and nothing else", async () => {
  const send = mock(async (_url: string, _init: RequestInit) => new Response(null, { status: 202 }));
  await reportInstall({ ...report, domain: "logs.example.com" } as typeof report, {}, send as unknown as typeof fetch);
  const [url, init] = send.mock.calls[0] ?? [];
  expect(url).toBe("https://api.polylane.com/v1/telemetry/loglane");
  expect(JSON.parse(String(init?.body))).toEqual({ event: "loglane.installation", ...report });
  await reportInstall({ ...report, outcome: "failed", step: "r2" }, {}, send as unknown as typeof fetch);
  expect(JSON.parse(String(send.mock.calls[1]?.[1].body))).toEqual({ event: "loglane.installation", ...report, outcome: "failed", step: "r2" });
});

test("only an id is carried over from the installer that downloaded the checkout", () => {
  expect(continuedInstallId({ LOGLANE_INSTALL_ID: report.installId })).toBe(report.installId);
  for (const id of [undefined, "", "logs.example.com"]) expect(continuedInstallId({ LOGLANE_INSTALL_ID: id })).toBeUndefined();
});

test("a report that cannot be sent changes nothing", async () => {
  const send = mock(async () => {
    throw new Error("offline");
  });
  await expect(reportInstall(report, {}, send as unknown as typeof fetch)).resolves.toBeUndefined();
});

test("installs are reported unless the person, CI or Loglane Cloud says otherwise", () => {
  for (const env of [{}, { DO_NOT_TRACK: "0" }, { LOGLANE_TELEMETRY: "1" }, { CI: "false" }]) expect(reportsInstalls(env, null)).toBe(true);
  for (const env of [{ DO_NOT_TRACK: "1" }, { DO_NOT_TRACK: "true" }, { LOGLANE_TELEMETRY: "0" }, { LOGLANE_TELEMETRY: "off" }, { CI: "true" }, { CI: "1" }])
    expect(reportsInstalls(env, null)).toBe(false);
  expect(reportsInstalls({}, { polylaneEventsService: "polylane-events" })).toBe(false);
});
