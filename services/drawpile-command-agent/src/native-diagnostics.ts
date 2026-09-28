// Only fixed native invariant names may cross the subprocess logging boundary.
// Native stderr can contain connection details and must never be logged verbatim.
const invariants = new Set([
  "client readiness", "session lock", "pinned description", "provenance request",
  "provisioning provenance", "completion marker", "session title", "persistent flag",
  "closed flag", "export fence", "autotitle flag", "auth-only flag", "allow-web flag",
  "preserve-chat flag", "session password flag", "operator password flag", "NSFM flag",
  "deputies flag", "idle policy", "invite policy", "listing policy", "reset threshold",
  "layer root/default", "PHOTO presentation", "PHOTO ACL", "route layer invariant",
  "contribution layer invariant", "feature policy", "PHOTO pixels",
]);

export function nativeContractInvariants(bytes: Uint8Array): string[] {
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { return []; }
  const values = new Set<string>();
  for (const line of text.split(/\r?\n/u)) {
    const match = /^Topomare session contract mismatch: (.+)$/u.exec(line);
    if (match && invariants.has(match[1]!)) values.add(match[1]!.replaceAll(" ", "_"));
  }
  return [...values];
}
