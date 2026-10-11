import { generateKeyPairSync } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig, validateProductionDatabaseUrl } from "../src/config.js";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((path) => rm(path, { recursive: true })));
});

describe("Rockdev API startup configuration", () => {
  it('enables the independently gated outdoor display and offline routing settings',async()=>{
    const fixture=await createFixture();
    const defaults=await loadConfig(fixture.environment);
    expect(defaults.outdoorMapEnabled).toBe(false);expect(defaults.offlineNavigationEnabled).toBe(false);
    const config=await loadConfig({...fixture.environment,ROCKDEV_OUTDOOR_MAP_ENABLED:'true',ROCKDEV_OFFLINE_NAVIGATION_ENABLED:'true',
      ROCKDEV_NAVIGATION_ORIGIN:'http://navigation:8002'});
    expect(config.outdoorMapEnabled).toBe(true);expect(config.offlineNavigationEnabled).toBe(true);
    expect(config.navigationOrigin).toBe('http://navigation:8002');
  });
  it("accepts RockDB's public API mount without allowing unrelated paths", async () => {
    const fixture = await createFixture();
    const config = await loadConfig({
      ...fixture.environment,
      ROCKDEV_ROCKDB_ORIGIN: "https://rockdb.topomare.de/api",
    });
    expect(config.rockdb.origin).toBe("https://rockdb.topomare.de/api");
    await expect(loadConfig({
      ...fixture.environment,
      ROCKDEV_ROCKDB_ORIGIN: "https://rockdb.topomare.de/review",
    })).rejects.toThrow();
  });

  it("cannot re-enable the retired Mergin browser handoff through environment variables", async () => {
    const fixture = await createFixture();
    const environment = {
      ...fixture.environment,
      ROCKDEV_MERGIN_BROWSER_SESSION_CREDENTIAL_FILE: "/missing/retired-secret",
      ROCKDEV_MERGIN_BROWSER_SESSION_INTERNAL_ORIGIN: "http://mergin-server:5000",
      ROCKDEV_MERGIN_BROWSER_SESSION_PUBLIC_ORIGIN: "https://rockdevmap.topomare.de",
      ROCKDEV_MERGIN_BROWSER_SESSION_PROJECT_ID: "rockdev-field",
      ROCKDEV_MERGIN_BROWSER_SESSION_PROJECT_PATH: "topomare/rockdev",
      ROCKDEV_MERGIN_PLACE_COMMANDS_ENABLED: "true",
    };
    const config=await loadConfig(environment);
    expect(config.featureFlags.merginPlaceCommands).toBe(true);
    expect(config).not.toHaveProperty("merginBrowserSession");
  });

  it("accepts one canonical multiline Ed25519 PKCS#8 signing key only", async () => {
    const fixture = await createFixture();
    const config = await loadConfig(fixture.environment);
    expect(config.featureFlags.merginPlaceCommands).toBe(false);
    expect(config.featureFlags.offlineSyncV9).toBe(false);
    expect(config.drawpileExternalAuth?.privateKey).toContain("\n");
    expect(config.platformAuthorization).not.toHaveProperty("tokenEndpoint");

    await writeFile(fixture.signingKeyPath, `${fixture.signingKey}\n`, { mode: 0o600 });
    await expect(loadConfig(fixture.environment)).rejects.toThrow(/Drawpile signing/u);

    const rsaKey = generateKeyPairSync("rsa", { modulusLength: 2_048 }).privateKey.export({
      format: "pem",
      type: "pkcs8",
    });
    await writeFile(fixture.signingKeyPath, rsaKey, { mode: 0o600 });
    await expect(loadConfig(fixture.environment)).rejects.toThrow(/Drawpile signing/u);

    await writeFile(fixture.signingKeyPath, fixture.signingKey, { mode: 0o600 });
    await chmod(fixture.signingKeyPath, 0o644);
    await expect(loadConfig(fixture.environment)).rejects.toThrow(/Drawpile signing/u);
  });

  it("keeps v9 sync opt-in during the disconnected field rollout",async()=>{
    const fixture=await createFixture();
    const config=await loadConfig({...fixture.environment,ROCKDEV_OFFLINE_SYNC_V9_ENABLED:"true"});
    expect(config.featureFlags.offlineSyncV9).toBe(true);
  });

  it("keeps every non-signing secret strictly single-line", async () => {
    const fixture = await createFixture();
    await writeFile(
      fixture.evidenceTokenPath,
      `${"e".repeat(32)}\nforbidden-second-line`,
      { mode: 0o600 },
    );
    await expect(loadConfig(fixture.environment)).rejects.toThrow(/RockDB evidence/u);
  });

  it("derives OAuth from the issuer and rejects the retired endpoint setting", async () => {
    const fixture = await createFixture();
    await expect(loadConfig({
      ...fixture.environment,
      ROCKDEV_PLATFORM_OIDC_TOKEN_ENDPOINT:
        "https://attacker.invalid/realms/topomare/protocol/openid-connect/token",
    })).rejects.toThrow(/not supported/u);
  });

  it("pins the production API database identity and address exactly", () => {
    expect(validateProductionDatabaseUrl(
      "postgresql://rockdev_api:private-password@database:5432/rockdev",
    )).toBe("postgresql://rockdev_api:private-password@database:5432/rockdev");
    for (const invalid of [
      "postgresql://rockdev_owner:private-password@database:5432/rockdev",
      "postgresql://rockdev_api:private-password@127.0.0.1:5432/rockdev",
      "postgresql://rockdev_api:private-password@database/rockdev",
      "postgresql://rockdev_api:private-password@database:5432/topomare",
      "postgresql://rockdev_api:private-password@DATABASE:5432/rockdev",
      "postgresql://rockdev%5fapi:private-password@database:5432/rockdev",
      "postgresql://rockdev_api:private-password@database:5432/rockdev?sslmode=disable",
      "postgresql://rockdev_api:private-password@database:5432/rockdev#fragment",
    ]) {
      expect(() => validateProductionDatabaseUrl(invalid)).toThrow(/rockdev_api@database:5432/u);
    }
  });

  it("requires the current DGT agent image for acquisition and raw-data recovery", async () => {
    const fixture = await createFixture();
    await expect(loadConfig({...fixture.environment,ROCKDEV_DGT_ACQUISITION_ENABLED:"true"}))
      .rejects.toThrow(/current agent image digest/u);
    const imageDigest = `sha256:${"b".repeat(64)}`;
    await expect(loadConfig({...fixture.environment,ROCKDEV_DGT_ACQUISITION_ENABLED:"true",ROCKDEV_DGT_AGENT_IMAGE_DIGEST:imageDigest}))
      .resolves.toMatchObject({dgtAgentImageDigest:imageDigest,featureFlags:{dgtAcquisition:true}});
  });

  it("binds current discovery credentials to the reviewed worker image and rejects retired settings", async () => {
    const fixture = await createFixture();
    const tokenPath = join(fixture.root, "detector-import-token");
    await writeFile(tokenPath, `${"d".repeat(40)}\n`, { mode: 0o600 });
    const imageDigest = `sha256:${"a".repeat(64)}`;
    await expect(loadConfig({
      ...fixture.environment,
      ROCKDEV_DISCOVERY_TOKEN_FILE: tokenPath,
      ROCKDEV_DISCOVERY_IMAGE_DIGEST: imageDigest,
      ROCKDEV_DISCOVERY_ENABLED: "true",
      ROCKDEV_SPATIAL_EPOCH_ENABLED: "true",
    })).resolves.toMatchObject({
      discoveryWorker: { token: "d".repeat(40), imageDigest },
    });
    await expect(loadConfig({
      ...fixture.environment,
      ROCKDEV_DISCOVERY_TOKEN_FILE: tokenPath,
    })).rejects.toThrow(/image digest/u);
    await expect(loadConfig({...fixture.environment,ROCKDEV_DISCOVERY_ENABLED:"true",ROCKDEV_DISCOVERY_TOKEN_FILE:tokenPath,
      ROCKDEV_DISCOVERY_IMAGE_DIGEST:imageDigest})).rejects.toThrow(/current spatial data/u);
    await expect(loadConfig({...fixture.environment,ROCKDEV_DETECTOR_IMPORT_TOKEN_FILE:tokenPath})).rejects.toThrow(/retired/u);
  });
});

async function createFixture(): Promise<{
  environment: NodeJS.ProcessEnv;
  evidenceTokenPath: string;
  root: string;
  signingKey: string;
  signingKeyPath: string;
}> {
  const root = await mkdtemp(join(tmpdir(), "rockdev-api-config-"));
  temporaryRoots.push(root);
  const signingKey = generateKeyPairSync("ed25519").privateKey.export({
    format: "pem",
    type: "pkcs8",
  }).toString();
  const databasePath = join(root, "database-url");
  const clientSecretPath = join(root, "platform-client-secret");
  const evidenceTokenPath = join(root, "catalog-evidence-token");
  const signingKeyPath = join(root, "drawpile-signing-key");
  await Promise.all([
    writeFile(
      databasePath,
      "postgresql://rockdev_api:private-password@database:5432/rockdev\n",
      { mode: 0o600 },
    ),
    writeFile(clientSecretPath, `${"c".repeat(40)}\n`, { mode: 0o600 }),
    writeFile(evidenceTokenPath, `${"e".repeat(40)}\n`, { mode: 0o600 }),
    writeFile(signingKeyPath, signingKey, { mode: 0o600 }),
  ]);
  return {
    root,
    evidenceTokenPath,
    signingKey,
    signingKeyPath,
    environment: {
      ROCKDEV_DEPLOYMENT_MODE: "development",
      ROCKDEV_DATABASE_URL_FILE: databasePath,
      ROCKDEV_PLATFORM_AUTHORIZATION_ORIGIN: "http://platform:3200",
      ROCKDEV_PLATFORM_OIDC_ISSUER: "http://identity:8080/realms/topomare",
      ROCKDEV_PLATFORM_SERVICE_OIDC_CLIENT_ID: "topomare-rockdev-api-service",
      ROCKDEV_PLATFORM_SERVICE_OIDC_CLIENT_SECRET_FILE: clientSecretPath,
      ROCKDEV_ROCKDB_ORIGIN: "http://rockdb-api:3000",
      ROCKDEV_CATALOG_EVIDENCE_TOKEN_FILE: evidenceTokenPath,
      ROCKDEV_DRAWPILE_ORIGIN: "https://rockdevdraw.topomare.de",
      ROCKDEV_DRAWPILE_EXTAUTH_GROUP: "rockdev-drawers",
      ROCKDEV_DRAWPILE_SIGNING_KEY_ID: "rockdev-drawpile-ed25519-2026-08",
      ROCKDEV_DRAWPILE_SIGNING_PRIVATE_KEY_FILE: signingKeyPath,
    },
  };
}
