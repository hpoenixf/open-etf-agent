import type { diagnoseDeployment, DoctorReport } from '../../src/deploy/doctor.mts';

declare const diagnose: typeof diagnoseDeployment;
declare const report: DoctorReport;

void diagnose({ mode: 'live', projectDir: 'fixtures', port: 8080 });
void diagnose();
// @ts-expect-error Only local port numbers are accepted, never URLs.
void diagnose({ port: 'https://example.com' });
// @ts-expect-error An arbitrary string is not a supported mode.
void diagnose({ mode: 'production' });
const version: 'deploy-doctor@1' = report.schemaVersion;
const node: string = report.checks.runtime.node;
void version;
void node;
const health = report.checks.health;
if (health.code === 'HTTP_RESPONDING') {
  const serviceVersion: null = health.serviceVersion;
  void serviceVersion;
}
if (health.code === 'PROBE_NOT_REQUESTED') {
  // @ts-expect-error An unrequested probe cannot have returned an HTTP status.
  void health.httpStatus;
}
if (report.checks.installation.code === 'DEPENDENCIES_INCOMPLETE') {
  const missing: number = report.checks.installation.missingDependencies;
  void missing;
}
// @ts-expect-error The report must not expose a live launch configuration.
void report.checks.configuration.liveConfig;
