import { ProtectedBackgroundReader } from "./background.js";
import { loadDrawpileCommandAgentConfig } from "./config.js";
import { SubprocessNativeRunner } from "./native-runner.js";
import { DrawpileCommandProcessor } from "./processor.js";
import { ProtectedRecordingReader } from "./recording.js";
import { createDrawpileCommandAgentServer } from "./server.js";
import { DurableCommandStore } from "./store.js";
import { DrawpileRevisionCoordinator } from "./revision-coordinator.js";
import { EditorActivityReporter, loadEditorActivityConfig } from "./editor-activity.js";
import { DrawpileSessionCapacitySchema, waitForDrawpileSessionCapacity } from "./session-capacity.js";
import { WebAdminSessionAdmin } from "./session-admin.js";

process.umask(0o077);

async function main(): Promise<void> {
  const config = await loadDrawpileCommandAgentConfig();
  const activityConfig = await loadEditorActivityConfig();
  const store = await DurableCommandStore.open(config.stateRoot);
  if (activityConfig) {
    const capacity = await waitForDrawpileSessionCapacity(activityConfig,
      DrawpileSessionCapacitySchema.parse(process.env.ROCKDEV_DRAWPILE_SESSION_COUNT_LIMIT));
    process.stdout.write(JSON.stringify({ event: "topomare.drawpile.session-capacity", ...capacity }) + "\n");
  }
  const backgroundReader = new ProtectedBackgroundReader({
    protectedMediaOrigin: config.protectedMediaOrigin,
    maximumInputBytes: config.maximumBackgroundBytes,
    maximumPixels: config.maximumPixels,
    minimumAuthorizationLifetimeMs: config.minimumAuthorizationLifetimeMs,
    fetchTimeoutMs: config.mediaTimeoutMs,
    expectedPixelDecoderSha256: config.expectedPixelDecoderSha256,
  });
  const runner = new SubprocessNativeRunner({
    executablePath: config.nativeExecutable,
    accountPassword: config.accountPassword,
    operatorRootSecret: config.operatorRootSecret,
    serverCertificate: config.serverCertificate,
    timeoutMs: config.nativeTimeoutMs,
    readinessTimeoutMs: config.readinessTimeoutMs,
  });
  const recordingReader = new ProtectedRecordingReader({
    recordingOrigin: config.recordingOrigin,
    maximumBytes: config.maximumRecordingBytes,
    minimumAuthorizationLifetimeMs: config.minimumAuthorizationLifetimeMs,
    fetchTimeoutMs: config.mediaTimeoutMs,
  });
  const processor = new DrawpileCommandProcessor(
    store,
    backgroundReader,
    recordingReader,
    runner,
    config.maximumConcurrentCommands,
    {},
    activityConfig ? new WebAdminSessionAdmin(activityConfig) : undefined,
  );
  const server = createDrawpileCommandAgentServer({
    config,
    processor,
    revisionCoordinator: new DrawpileRevisionCoordinator(store, runner),
    readinessProbe: () => runner.probeServerCapability(),
  });
  const activityReporter = activityConfig ? new EditorActivityReporter(activityConfig) : undefined;
  let activityTimer: NodeJS.Timeout | undefined;
  let activityRunning = false;
  const reportActivity = (): void => {
    if (!activityReporter || activityRunning) return;
    activityRunning = true;
    void activityReporter.tick().catch(() => {
      process.stderr.write("topomare-drawpile-command-agent editor activity reconciliation failed\n");
    }).finally(() => { activityRunning = false; });
  };
  let closePromise: Promise<void> | undefined;
  const close = async (): Promise<void> => {
    closePromise ??= (async () => {
      try {
        if (activityTimer) clearInterval(activityTimer);
        await server.close().catch(() => undefined);
        await processor.drain();
        store.close();
      } finally {
        config.accountPassword.fill(0);
        config.operatorRootSecret.fill(0);
        config.tlsKey.fill(0);
        config.tlsCertificate.fill(0);
        config.serverCertificate.fill(0);
      }
    })();
    return closePromise;
  };
  const closeForSignal = (): void => {
    void close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.once("SIGTERM", closeForSignal);
  process.once("SIGINT", closeForSignal);
  try {
    await server.listen({ host: config.httpsHost, port: config.httpsPort });
    if (activityReporter) {
      reportActivity();
      activityTimer = setInterval(reportActivity, 2_000);
      activityTimer.unref();
    }
    process.stdout.write("topomare-drawpile-command-agent listening\n");
  } catch (error) {
    await close();
    throw error;
  }
}

main().catch(() => {
  process.stderr.write("topomare-drawpile-command-agent failed to start\n");
  process.exitCode = 1;
});
