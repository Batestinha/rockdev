import { constants as fsConstants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { createDatabasePool } from "../services/api/src/database.js";
import {
  MerginCe2025_7_3ProvisioningTransport,
  merginEmailForUser,
  merginUsernameForUser,
  readMerginProvisioningInputs,
} from "./lib/mergin-provisioning.js";

const MAX_PASSWORD_BYTES = 1024;
const EXPECTED_PROJECT_FOREIGN_KEYS = new Set([
  "public.access_request.project_id",
  "public.latest_project_files.project_id",
  "public.project_file_path.project_id",
  "public.project_member.project_id",
  "public.project_version.project_id",
  "public.upload.project_id",
]);

const argumentsProvided = process.argv.slice(2);
const manifestIndex = argumentsProvided.indexOf("--manifest");
const passwordIndex = argumentsProvided.indexOf("--ce-database-password-file");
const manifestPath = manifestIndex < 0 ? undefined : argumentsProvided[manifestIndex + 1];
const passwordPath = passwordIndex < 0 ? undefined : argumentsProvided[passwordIndex + 1];
if (
  argumentsProvided.length !== 5 ||
  argumentsProvided.at(-1) !== "--apply" ||
  manifestPath === undefined ||
  passwordPath === undefined ||
  !isAbsolute(manifestPath) ||
  !isAbsolute(passwordPath)
) {
  throw new Error(
    "Usage: recover-mergin-ce-from-ledger.ts --manifest /absolute/manifest.json " +
      "--ce-database-password-file /absolute/password --apply",
  );
}

async function readPassword(path: string): Promise<string> {
  const handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || (metadata.mode & 0o7777) !== 0o600) {
      throw new Error("Mergin CE recovery password must be a regular mode-0600 file");
    }
    if (metadata.size < 32 || metadata.size > MAX_PASSWORD_BYTES) {
      throw new Error("Mergin CE recovery password has an invalid size");
    }
    const password = (await handle.readFile("utf8")).trim();
    if (!/^[A-Za-z0-9!#$%&*+,.\-:;=?@^_~]{32,512}$/u.test(password)) {
      throw new Error("Mergin CE recovery password has an invalid format");
    }
    return password;
  } finally {
    await handle.close();
  }
}

const AccountProjectionSchema = z.object({
  user_id: z.string().uuid(),
  mergin_username: z.string().min(1).max(80),
  credential_secret_ref: z.string().min(10).max(1000),
  active: z.boolean(),
  upstream_user_id: z.coerce.number().int().positive().safe(),
  revocation_reason: z.string().min(1).max(1000).nullable(),
});
const ProjectProjectionSchema = z.object({
  id: z.string().min(1).max(255),
  upstream_project_id: z.string().uuid(),
  project_path: z.string().min(1).max(500),
  field_schema_version: z.string().min(1).max(255),
  enabled: z.boolean(),
  disable_reason: z.string().min(1).max(1000).nullable(),
});
const CeAccountSchema = z.object({
  id: z.coerce.number().int().positive().safe(),
  username: z.string().min(1).max(80),
  email: z.string().email().max(120),
  active: z.boolean(),
  is_admin: z.boolean(),
});

const inputs = await readMerginProvisioningInputs(manifestPath);
const cePassword = await readPassword(passwordPath);
const rockdevPool = createDatabasePool(inputs.databaseUrl);
const cePool = createDatabasePool(
  `postgresql://mergin:${encodeURIComponent(cePassword)}@mergin-database:5432/mergin`,
);

try {
  if (inputs.manifest.projects.length !== 1 || inputs.manifest.accounts.length === 0) {
    throw new Error("Mergin CE recovery requires one declared project and at least one account");
  }
  const declaredProject = inputs.manifest.projects[0]!;
  const accountResult = await rockdevPool.query(
    `SELECT user_id::text, mergin_username, credential_secret_ref, active,
            upstream_user_id::text, revocation_reason
       FROM rockdev.mergin_account_projections
      WHERE provider_namespace = $1
      ORDER BY upstream_user_id`,
    [inputs.manifest.providerNamespace],
  );
  const projections = z.array(AccountProjectionSchema).parse(accountResult.rows);
  if (projections.length !== inputs.manifest.accounts.length) {
    throw new Error("Mergin CE recovery account declaration does not match the immutable ledger");
  }
  const declarations = new Map(
    inputs.manifest.accounts.map((account) => [account.topomareUserId, account]),
  );
  for (const projection of projections) {
    const declaration = declarations.get(projection.user_id);
    if (
      declaration === undefined ||
      projection.mergin_username !== merginUsernameForUser(projection.user_id) ||
      projection.credential_secret_ref !== declaration.credentialSecretRef ||
      projection.active !== (declaration.state === "active") ||
      projection.revocation_reason !==
        (declaration.state === "active" ? null : declaration.disableReason)
    ) {
      throw new Error("Mergin CE recovery account identity conflicts with the immutable ledger");
    }
  }
  const projectResult = await rockdevPool.query(
    `SELECT id, upstream_project_id::text, project_path, field_schema_version,
            enabled, disable_reason
       FROM rockdev.mergin_projects
      WHERE provider_namespace = $1 AND id = $2`,
    [inputs.manifest.providerNamespace, declaredProject.localProjectId],
  );
  if (projectResult.rows.length !== 1) {
    throw new Error("Mergin CE recovery project declaration is absent from the immutable ledger");
  }
  const projectProjection = ProjectProjectionSchema.parse(projectResult.rows[0]);
  if (
    projectProjection.project_path !==
      `${inputs.manifest.workspaceName}/${declaredProject.projectName}` ||
    projectProjection.field_schema_version !== declaredProject.fieldSchemaVersion ||
    projectProjection.enabled !== (declaredProject.state === "active") ||
    projectProjection.disable_reason !==
      (declaredProject.state === "active" ? null : declaredProject.disableReason)
  ) {
    throw new Error("Mergin CE recovery project identity conflicts with the immutable ledger");
  }

  const authority = await cePool.query<{
    current_user: string;
    current_database: string;
    server_address: string;
    server_port: number;
  }>(
    `SELECT current_user, current_database() AS current_database,
            inet_server_addr()::text AS server_address, inet_server_port() AS server_port`,
  );
  const authorityRow = authority.rows[0];
  if (
    authority.rows.length !== 1 ||
    authorityRow?.current_user !== "mergin" ||
    authorityRow.current_database !== "mergin" ||
    authorityRow.server_port !== 5432
  ) {
    throw new Error("Mergin CE recovery database authority is not exact");
  }
  const foreignKeys = await cePool.query<{ signature: string }>(
    `SELECT 'public.' || child.relname || '.' || child_column.attname AS signature
       FROM pg_constraint AS constraint_record
       JOIN pg_class AS parent ON parent.oid = constraint_record.confrelid
       JOIN pg_namespace AS parent_namespace ON parent_namespace.oid = parent.relnamespace
       JOIN pg_class AS child ON child.oid = constraint_record.conrelid
       JOIN pg_namespace AS child_namespace ON child_namespace.oid = child.relnamespace
       JOIN pg_attribute AS child_column
         ON child_column.attrelid = child.oid
        AND child_column.attnum = constraint_record.conkey[1]
      WHERE constraint_record.contype = 'f'
        AND parent_namespace.nspname = 'public'
        AND parent.relname = 'project'
        AND child_namespace.nspname = 'public'
      ORDER BY signature`,
  );
  const observedForeignKeys = new Set(foreignKeys.rows.map((row) => row.signature));
  if (
    observedForeignKeys.size !== EXPECTED_PROJECT_FOREIGN_KEYS.size ||
    [...EXPECTED_PROJECT_FOREIGN_KEYS].some((signature) => !observedForeignKeys.has(signature))
  ) {
    throw new Error("Mergin CE recovery refuses an unpinned project foreign-key schema");
  }

  const transport = new MerginCe2025_7_3ProvisioningTransport({
    merginOrigin: inputs.manifest.merginOrigin,
  });
  const operator = await transport.prepareOperator({
    credential: inputs.operatorCredential,
    workspaceName: inputs.manifest.workspaceName,
  });
  const ceAccounts = z.array(CeAccountSchema).parse(
    (await cePool.query(
      `SELECT id, username, email, active, is_admin FROM public."user" ORDER BY id`,
    )).rows,
  );
  if (
    ceAccounts.length === 0 ||
    ceAccounts[0]?.id !== operator.upstreamUserId ||
    ceAccounts[0].username !== operator.username ||
    !ceAccounts[0].active ||
    !ceAccounts[0].is_admin
  ) {
    throw new Error("Mergin CE recovery operator baseline is not exact");
  }
  const expectedById = new Map(projections.map((projection) => [projection.upstream_user_id, projection]));
  for (const ceAccount of ceAccounts.slice(1)) {
    const projection = expectedById.get(ceAccount.id);
    if (
      projection === undefined ||
      ceAccount.username !== projection.mergin_username ||
      ceAccount.email !== merginEmailForUser(projection.user_id) ||
      ceAccount.is_admin ||
      (projection.active && !ceAccount.active)
    ) {
      throw new Error("Mergin CE recovery found an undeclared or conflicting account");
    }
  }
  const existingIds = new Set(ceAccounts.map((account) => account.id));
  let expectedNextId = operator.upstreamUserId + 1;
  for (const projection of projections) {
    if (projection.upstream_user_id !== expectedNextId) {
      throw new Error("Mergin CE recovery account IDs are not a contiguous operator suffix");
    }
    expectedNextId += 1;
    if (existingIds.has(projection.upstream_user_id)) continue;
    const priorMissing = projections.some(
      (candidate) =>
        candidate.upstream_user_id < projection.upstream_user_id &&
        !existingIds.has(candidate.upstream_user_id),
    );
    if (priorMissing) throw new Error("Mergin CE recovery account prefix is incomplete");
    await cePool.query(
      `SELECT setval(pg_get_serial_sequence('public."user"', 'id'), $1, true)`,
      [projection.upstream_user_id - 1],
    );
    const credential = inputs.accountCredentials.get(projection.user_id);
    if (credential === undefined) throw new Error("Mergin CE recovery credential is absent");
    const created = await transport.createAccount({
      username: projection.mergin_username,
      email: merginEmailForUser(projection.user_id),
      password: credential.password,
      workspaceId: operator.workspaceId,
    });
    if (created.id !== projection.upstream_user_id) {
      throw new Error("Mergin CE recovery account was assigned an unexpected upstream ID");
    }
    existingIds.add(created.id);
  }

  const ceProjects = await cePool.query<{
    id: string;
    name: string;
    workspace_id: number;
    latest_version: number;
    public: boolean;
    removed_at: Date | null;
  }>(
    `SELECT id::text, name, workspace_id, latest_version, public, removed_at
       FROM public.project ORDER BY created, id`,
  );
  if (ceProjects.rows.length > 1) {
    throw new Error("Mergin CE recovery found undeclared projects");
  }
  let observedProject = ceProjects.rows[0];
  if (observedProject === undefined) {
    const created = await transport.createProject(
      inputs.manifest.workspaceName,
      declaredProject.projectName,
    );
    observedProject = {
      id: created.id,
      name: created.name,
      workspace_id: operator.workspaceId,
      latest_version: 0,
      public: false,
      removed_at: null,
    };
  }
  if (
    observedProject.name !== declaredProject.projectName ||
    observedProject.workspace_id !== operator.workspaceId ||
    observedProject.latest_version !== 0 ||
    observedProject.public ||
    observedProject.removed_at !== null
  ) {
    throw new Error("Mergin CE recovery project baseline is not exact native v0");
  }
  const expectedProjectId = projectProjection.upstream_project_id;
  if (observedProject.id !== expectedProjectId) {
    const client = await cePool.connect();
    try {
      await client.query("BEGIN");
      const source = await client.query(
        `SELECT id FROM public.project WHERE id = $1::uuid FOR UPDATE`,
        [observedProject.id],
      );
      const target = await client.query(
        `SELECT id FROM public.project WHERE id = $1::uuid`,
        [expectedProjectId],
      );
      if (source.rows.length !== 1 || target.rows.length !== 0) {
        throw new Error("Mergin CE recovery project re-key precondition failed");
      }
      await client.query(
        `INSERT INTO public.project (
           id, name, storage_params, created, creator_id, updated, tags, disk_usage,
           latest_version, workspace_id, removed_at, removed_by, public, locked_until
         )
         SELECT $2::uuid, $3::text, storage_params, created, creator_id, updated, tags, disk_usage,
                latest_version, workspace_id, removed_at, removed_by, public, locked_until
           FROM public.project WHERE id = $1::uuid`,
        [observedProject.id, expectedProjectId, `${observedProject.name}.ledger-recovery`],
      );
      for (const relation of [
        "access_request",
        "latest_project_files",
        "project_file_path",
        "project_member",
        "project_version",
        "upload",
      ]) {
        await client.query(
          `UPDATE public.${relation} SET project_id = $2::uuid WHERE project_id = $1::uuid`,
          [observedProject.id, expectedProjectId],
        );
      }
      await client.query(`DELETE FROM public.project WHERE id = $1::uuid`, [observedProject.id]);
      await client.query(`UPDATE public.project SET name = $2 WHERE id = $1::uuid`, [
        expectedProjectId,
        observedProject.name,
      ]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  const recovered = await transport.readProject(
    inputs.manifest.workspaceName,
    declaredProject.projectName,
  );
  if (
    recovered?.id !== expectedProjectId ||
    recovered.version !== "v0" ||
    recovered.files.length !== 0
  ) {
    throw new Error("Mergin CE recovery project verification failed");
  }
  process.stdout.write(
    `${JSON.stringify({
      schemaVersion: "rockdev.mergin-ce-ledger-recovery.v1",
      providerNamespace: inputs.manifest.providerNamespace,
      recoveredAccountIds: projections.map((projection) => projection.upstream_user_id),
      recoveredProjectId: expectedProjectId,
      status: "recovered",
    })}\n`,
  );
} finally {
  await Promise.all([rockdevPool.end(), cePool.end()]);
}
