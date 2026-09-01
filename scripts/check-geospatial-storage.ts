import { spawnSync } from "node:child_process";
import { basename, dirname, isAbsolute, normalize, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { readFile, realpath, statfs } from "node:fs/promises";
import { z } from "zod";

const DEFAULTS = {
  mount: "/srv/topomare-data",
  device: "/dev/disk/by-id/wwn-0x5000c500fa526e6f",
  source: "/dev/mapper/topomare-data",
  usbId: "0bc2:aa15",
  maximumReallocated: 8,
  maximumCommandTimeoutRaw: 17_180_131_337,
  maximumAtaErrors: 3,
  minimumFreeGiB: 128,
  kernelSince: "-10 minutes",
} as const;

const MountSchema = z.object({
  filesystems: z.array(z.object({
    source: z.string().min(1),
    target: z.string().min(1),
    fstype: z.string().min(1),
    options: z.string().min(1),
  }).strict()).length(1),
}).strict();

const SmartctlSchema = z.object({
  smartctl: z.object({ exit_status: z.number().int().nonnegative() }).passthrough(),
  smart_status: z.object({ passed: z.boolean() }).passthrough(),
  temperature: z.object({ current: z.number().finite() }).passthrough(),
  ata_smart_attributes: z.object({
    table: z.array(z.object({
      id: z.number().int().positive(),
      raw: z.object({ value: z.number().int().nonnegative() }).passthrough(),
    }).passthrough()),
  }).passthrough(),
  ata_smart_error_log: z.object({
    extended: z.object({ count: z.number().int().nonnegative() }).passthrough(),
  }).passthrough(),
  ata_smart_self_test_log: z.object({
    extended: z.object({
      table: z.array(z.object({
        status: z.object({ passed: z.boolean() }).passthrough(),
      }).passthrough()).min(1),
    }).passthrough(),
  }).passthrough(),
}).passthrough();

type SmartctlDocument = z.infer<typeof SmartctlSchema>;

export type SmartLimits = {
  maximumReallocated: number;
  maximumCommandTimeoutRaw: number;
  maximumAtaErrors: number;
};

function invariant(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function boundedInteger(value: string | undefined, fallback: number, label: string): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  invariant(Number.isSafeInteger(parsed) && parsed >= 0, `${label} must be a non-negative integer`);
  return parsed;
}

function absoluteNormalizedPath(value: string, label: string): string {
  invariant(isAbsolute(value) && normalize(value) === value, `${label} must be absolute and normalized`);
  return value;
}

function executeText(command: string, arguments_: string[], allowedExitMask = 0): string {
  const result = spawnSync(command, arguments_, {
    encoding: "utf8",
    maxBuffer: 8 * 1_048_576,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error) throw result.error;
  const status = result.status ?? 1;
  invariant((status & ~allowedExitMask) === 0, `${command} failed: ${result.stderr.trim()}`);
  invariant(result.stdout.length <= 8 * 1_048_576, `${command} output exceeded its bound`);
  return result.stdout;
}

export function parseUdevProperties(value: string): Map<string, string> {
  const properties = new Map<string, string>();
  for (const line of value.split("\n")) {
    if (!line) continue;
    const separator = line.indexOf("=");
    invariant(separator > 0, "udevadm returned a malformed property line");
    properties.set(line.slice(0, separator), line.slice(separator + 1));
  }
  return properties;
}

function smartAttribute(document: SmartctlDocument, id: number): number {
  const attribute = document.ata_smart_attributes.table.find((candidate) => candidate.id === id);
  invariant(attribute, `SMART attribute ${id} is missing`);
  return attribute.raw.value;
}

export function validateSmartctlDocument(
  value: unknown,
  limits: SmartLimits,
): {
  temperatureCelsius: number;
  reallocatedSectors: number;
  commandTimeoutRaw: number;
  ataErrorCount: number;
} {
  const document = SmartctlSchema.parse(value);
  invariant(document.smart_status.passed, "SMART overall health did not pass");
  invariant(document.temperature.current < 55, "disk temperature reached the 55 C stop threshold");
  const reallocatedSectors = smartAttribute(document, 5);
  const reportedUncorrectable = smartAttribute(document, 187);
  const commandTimeoutRaw = smartAttribute(document, 188);
  const pendingSectors = smartAttribute(document, 197);
  const offlineUncorrectable = smartAttribute(document, 198);
  const crcErrors = smartAttribute(document, 199);
  const ataErrorCount = document.ata_smart_error_log.extended.count;
  invariant(reallocatedSectors <= limits.maximumReallocated, "reallocated-sector count increased");
  invariant(reportedUncorrectable === 0, "reported-uncorrectable count is nonzero");
  invariant(commandTimeoutRaw <= limits.maximumCommandTimeoutRaw, "command-timeout count increased");
  invariant(pendingSectors === 0, "pending-sector count is nonzero");
  invariant(offlineUncorrectable === 0, "offline-uncorrectable count is nonzero");
  invariant(crcErrors === 0, "UDMA CRC error count is nonzero");
  invariant(ataErrorCount <= limits.maximumAtaErrors, "ATA error-log count increased");
  invariant(
    document.ata_smart_self_test_log.extended.table[0]?.status.passed,
    "latest SMART self-test did not pass",
  );
  return {
    temperatureCelsius: document.temperature.current,
    reallocatedSectors,
    commandTimeoutRaw,
    ataErrorCount,
  };
}

async function findUsbDevicePath(blockName: string): Promise<string> {
  let current = await realpath(`/sys/class/block/${blockName}/device`);
  while (current !== "/") {
    try {
      await Promise.all([readFile(`${current}/idVendor`), readFile(`${current}/idProduct`)]);
      return current;
    } catch {
      current = dirname(current);
    }
  }
  throw new Error("block device has no USB ancestor");
}

export async function checkGeospatialStorage(arguments_: string[]): Promise<Record<string, unknown>> {
  const { values } = parseArgs({
    args: arguments_,
    strict: true,
    options: {
      path: { type: "string" },
      mount: { type: "string" },
      device: { type: "string" },
      source: { type: "string" },
      "usb-id": { type: "string" },
      "maximum-reallocated": { type: "string" },
      "maximum-command-timeout-raw": { type: "string" },
      "maximum-ata-errors": { type: "string" },
      "minimum-free-gib": { type: "string" },
      "kernel-since": { type: "string" },
    },
  });
  invariant(values.path, "--path is required");
  const outputPath = absoluteNormalizedPath(values.path, "--path");
  const mountPath = absoluteNormalizedPath(values.mount ?? DEFAULTS.mount, "--mount");
  const devicePath = absoluteNormalizedPath(values.device ?? DEFAULTS.device, "--device");
  const expectedSource = absoluteNormalizedPath(values.source ?? DEFAULTS.source, "--source");
  const usbId = values["usb-id"] ?? DEFAULTS.usbId;
  invariant(/^[0-9a-f]{4}:[0-9a-f]{4}$/u.test(usbId), "--usb-id is invalid");
  const limits = {
    maximumReallocated: boundedInteger(
      values["maximum-reallocated"], DEFAULTS.maximumReallocated, "--maximum-reallocated",
    ),
    maximumCommandTimeoutRaw: boundedInteger(
      values["maximum-command-timeout-raw"],
      DEFAULTS.maximumCommandTimeoutRaw,
      "--maximum-command-timeout-raw",
    ),
    maximumAtaErrors: boundedInteger(
      values["maximum-ata-errors"], DEFAULTS.maximumAtaErrors, "--maximum-ata-errors",
    ),
  };
  const minimumFreeGiB = boundedInteger(
    values["minimum-free-gib"], DEFAULTS.minimumFreeGiB, "--minimum-free-gib",
  );
  const [resolvedOutput, resolvedMount, resolvedDevice] = await Promise.all([
    realpath(outputPath), realpath(mountPath), realpath(devicePath),
  ]);
  const relativeOutput = relative(resolvedMount, resolvedOutput);
  invariant(relativeOutput !== "" && !relativeOutput.startsWith(".."), "output is outside the expected mount");

  const mountDocument = MountSchema.parse(JSON.parse(executeText("findmnt", [
    "-J", "-o", "SOURCE,TARGET,FSTYPE,OPTIONS", "--target", resolvedOutput,
  ])));
  const mount = mountDocument.filesystems[0]!;
  const mountOptions = new Set(mount.options.split(","));
  invariant(mount.target === resolvedMount, "output resolved to an unexpected mount");
  invariant(mount.source === expectedSource, "output mount uses an unexpected source");
  invariant(mount.fstype === "ext4", "output mount is not ext4");
  invariant(mountOptions.has("rw") && !mountOptions.has("ro"), "output mount is not writable");
  invariant(mountOptions.has("errors=remount-ro"), "output mount lacks fail-closed error handling");
  invariant(!mountOptions.has("emergency_ro"), "output mount is in emergency read-only mode");

  const blockName = basename(resolvedDevice);
  invariant(/^[a-z]+$/u.test(blockName), "storage device did not resolve to a whole block device");
  const properties = parseUdevProperties(executeText("udevadm", [
    "info", "--query=property", "--name", devicePath,
  ]));
  invariant(properties.get("ID_USB_DRIVER") === "usb-storage", "device is not using usb-storage");
  const usbPath = await findUsbDevicePath(blockName);
  const [vendor, product, quirks, queueDepth, queuedRequests] = await Promise.all([
    readFile(`${usbPath}/idVendor`, "utf8"),
    readFile(`${usbPath}/idProduct`, "utf8"),
    readFile("/sys/module/usb_storage/parameters/quirks", "utf8"),
    readFile(`/sys/class/block/${blockName}/device/queue_depth`, "utf8"),
    readFile(`/sys/class/block/${blockName}/queue/nr_requests`, "utf8"),
  ]);
  invariant(`${vendor.trim()}:${product.trim()}` === usbId, "unexpected USB storage device identity");
  invariant(quirks.split(",").some((entry) => entry.trim() === `${usbId}:u`), "IGNORE_UAS is not active");
  invariant(queueDepth.trim() === "1", "storage queue depth is not one");
  invariant(Number(queuedRequests.trim()) <= 2, "storage request queue is larger than two");

  const filesystem = await statfs(resolvedOutput, { bigint: true });
  const freeBytes = filesystem.bavail * filesystem.bsize;
  const minimumFreeBytes = BigInt(minimumFreeGiB) * 1_073_741_824n;
  invariant(freeBytes >= minimumFreeBytes, `output storage has less than ${minimumFreeGiB} GiB free`);

  const smartText = executeText("sudo", ["-n", "smartctl", "-x", "-j", "-d", "sat", devicePath], 64);
  const smart = validateSmartctlDocument(JSON.parse(smartText), limits);
  const kernelLog = executeText("journalctl", [
    "-k", "--since", values["kernel-since"] ?? DEFAULTS.kernelSince, "--no-pager",
  ]);
  const storageError = new RegExp(
    `I/O error, dev ${blockName}|Internal target failure|EXT4-fs error \\(device dm-|JBD2: I/O error`,
    "u",
  );
  invariant(!storageError.test(kernelLog), "recent kernel storage errors are present");

  return {
    status: "PASS",
    mount: { source: mount.source, target: mount.target, freeBytes: freeBytes.toString() },
    transport: { usbId, driver: "usb-storage", queueDepth: 1, queuedRequests: Number(queuedRequests.trim()) },
    smart,
  };
}

async function main(): Promise<void> {
  console.log(JSON.stringify(await checkGeospatialStorage(process.argv.slice(2))));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
