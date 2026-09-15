interface ResponseSchema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false; error: unknown };
}

/** Keep strict response validation while giving an older open page a recovery action. */
export class ServerContractError extends Error {
  constructor(resource: string, cause: unknown) {
    super(`This page cannot read the current ${resource}. Update Rockdev and try again.`, { cause });
    this.name = "ServerContractError";
  }
}

export function parseServerContract<T>(schema: ResponseSchema<T>, value: unknown, resource: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new ServerContractError(resource, result.error);
  return result.data;
}
