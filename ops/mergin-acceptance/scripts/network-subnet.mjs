import { isIPv4 } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** A bounded private IPv4 network leaves room for every disposable service.
 * Docker remains authoritative for overlap with its existing networks. */
export function validateMerginAcceptanceSubnet(value) {
  if (typeof value !== "string") throw new Error("Mergin acceptance requires a canonical private IPv4 /24 to /28 subnet");
  const match = /^([^/]+)\/(24|25|26|27|28)$/u.exec(value);
  if (!match || match[0] !== value || !isIPv4(match[1])) throw new Error("Mergin acceptance requires a canonical private IPv4 /24 to /28 subnet");
  const octets = match[1].split(".").map(Number);
  const address = octets.reduce((total, octet) => total * 256 + octet, 0);
  const privateAddress = octets[0] === 10 || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
    (octets[0] === 192 && octets[1] === 168);
  if (!privateAddress || address % 2 ** (32 - Number(match[2])) !== 0)
    throw new Error("Mergin acceptance requires a canonical private IPv4 /24 to /28 subnet");
  return value;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw new Error("Supply one acceptance subnet");
    process.stdout.write(validateMerginAcceptanceSubnet(process.argv[2]));
  } catch (error) {
    console.error(error.message); process.exitCode = 1;
  }
}
