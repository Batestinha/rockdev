import { AsyncLocalStorage } from "node:async_hooks";
import type {
  RockdevPermissionKey,
} from "@topomare/rockdev-contracts";
import {
  PlatformRockdevAuthorizationError,
  type PlatformCredential,
  type PlatformRockdevAuthorizationProvider,
  type RockdevActor,
} from "./platform-rockdev-authorization-provider.js";

export interface AccessDecision {
  allowed: boolean;
  reason: "ALLOWED" | "ACCOUNT_INACTIVE" | "SERVICE_DISABLED" | "EXPLICIT_DENY" | "DEFAULT_DENY";
  matchingGrantIds: string[];
}

interface RequestAuthorizationContext {
  credential: PlatformCredential;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  actor: RockdevActor;
  decisions: Map<RockdevPermissionKey, Promise<RockdevActor>>;
  observeAuthorization?: ((permissionKey:RockdevPermissionKey,latencyMs:number)=>void) | undefined;
}

export class AccessService {
  readonly #context = new AsyncLocalStorage<RequestAuthorizationContext>();

  constructor(private readonly provider: PlatformRockdevAuthorizationProvider) {}

  async runAuthorized<T>(
    input: {
      credential: PlatformCredential;
      method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
      path: string;
      permissionKey: RockdevPermissionKey;
    },
    operation: (actor: RockdevActor) => Promise<T>,
    observeAuthorization?: (permissionKey:RockdevPermissionKey,latencyMs:number)=>void,
  ): Promise<T> {
    const started=performance.now();
    const initial = this.provider.authorize(input).finally(()=>
      observeAuthorization?.(input.permissionKey,Math.round(performance.now()-started)));
    const actor = await initial;
    return this.#context.run(
      { ...input, actor, decisions: new Map([[input.permissionKey, initial]]),observeAuthorization },
      () => operation(actor),
    );
  }

  currentActor(): RockdevActor {
    const context = this.#context.getStore();
    if (!context) throw new Error("Rockdev domain service used outside an authorized request");
    return context.actor;
  }

  currentCredential(): PlatformCredential {
    const context = this.#context.getStore();
    if (!context) throw new Error("Rockdev domain service used outside an authorized request");
    return context.credential;
  }

  async check(input: {
    userId: string;
    applicationKey: string;
    permissionKey: string;
    resourceType?: string;
    resourceId?: string;
  }, options?: { fresh?: boolean }): Promise<AccessDecision> {
    const context = this.#context.getStore();
    if (
      !context ||
      input.applicationKey !== "rockdev" ||
      input.userId !== context.actor.topomareUserId ||
      input.resourceType !== undefined ||
      input.resourceId !== undefined
    ) {
      return { allowed: false, reason: "DEFAULT_DENY", matchingGrantIds: [] };
    }
    const permission = RockdevPermissionKeyValue(input.permissionKey);
    if (!permission) {
      return { allowed: false, reason: "DEFAULT_DENY", matchingGrantIds: [] };
    }
    // A batch may contain several writes after one view authorization. Recheck
    // each operation so a grant revoked during the batch stops the next write.
    let decision = options?.fresh ? undefined : context.decisions.get(permission);
    if (!decision) {
      const started=performance.now();
      decision = this.provider.authorize({
        credential: context.credential,
        method: context.method,
        path: context.path,
        permissionKey: permission,
      }).finally(()=>context.observeAuthorization?.(permission,Math.round(performance.now()-started)));
      if (!options?.fresh) context.decisions.set(permission, decision);
    }
    try {
      const actor = await decision;
      if (actor.topomareUserId !== context.actor.topomareUserId) {
        throw new Error("platform authorization decisions changed actor within one request");
      }
      return {
        allowed: true,
        reason: "ALLOWED",
        matchingGrantIds: [actor.providerDecisionId],
      };
    } catch (error) {
      if (
        error instanceof PlatformRockdevAuthorizationError &&
        error.code !== "denied"
      ) {
        throw error;
      }
      const deniedReason = typeof error === "object" && error !== null && "deniedReason" in error
        ? String(error.deniedReason)
        : "DEFAULT_DENY";
      return {
        allowed: false,
        reason: deniedReason === "ACCOUNT_INACTIVE"
          ? "ACCOUNT_INACTIVE"
          : deniedReason === "APPLICATION_DISABLED"
            ? "SERVICE_DISABLED"
            : deniedReason === "EXPLICIT_DENY"
              ? "EXPLICIT_DENY"
              : "DEFAULT_DENY",
        matchingGrantIds: [],
      };
    }
  }
}

function RockdevPermissionKeyValue(value: string): RockdevPermissionKey | undefined {
  const values: RockdevPermissionKey[] = [
    "rockdev.view",
    "rockdev.location.create",
    "rockdev.location.transition",
    "rockdev.curate",
    "rockdev.boulder.add",
    "rockdev.photo.add",
    "rockdev.photo.delete-own-unfrozen",
    "rockdev.topo.draw",
    "rockdev.admin",
    "rockdev.dgt.worker",
  ];
  return values.find((candidate) => candidate === value);
}
