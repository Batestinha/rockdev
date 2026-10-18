/** Keep the v1/v2 response shapes compatible with retained strict clients.
 * The publishing-account binding belongs to the private stored upload/audit;
 * shared account availability is exposed by the existing account-status route. */
export function osmPublicPayload(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(osmPublicPayload);
  if (value && typeof value === 'object' && Object.hasOwn(value, 'publishingAccount')) {
    const {publishingAccount: _, ...publicValue} = value as Record<string, unknown>;
    return publicValue;
  }
  return value;
}
