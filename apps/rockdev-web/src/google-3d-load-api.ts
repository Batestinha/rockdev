import { Google3DLoadAllowanceSchema } from "@topomare/rockdev-contracts";
import { apiRequest } from "@topomare/rockdev-web-ui";

export async function reserveGoogle3DLoad(): Promise<void> {
  let response: Response;
  try {
    response = await apiRequest("/v1/rockdev/maps/google-3d/loads", {
      method: "POST", body: "{}", headers: { "content-type": "application/json" },
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000),
    });
    if (response.status !== 201 && response.status !== 429) throw new Error("Unexpected allowance response");
    const reader = response.body!.getReader();
    let text = "", bytes = 0;
    const decoder = new TextDecoder("utf-8", { fatal: true });
    try {
      for (;;) {
        const part = await reader.read(); if (part.done) break;
        bytes += part.value.byteLength; if (bytes > 4096) throw new Error("Allowance response exceeds its limit");
        text += decoder.decode(part.value, { stream: true });
      }
      text += decoder.decode();
    } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
    const result = Google3DLoadAllowanceSchema.parse(JSON.parse(text));
    if (result.allowed && response.status === 201) return;
    if (!result.allowed && response.status === 429) {
      throw new Google3DLimitError(`Rockdev’s ${result.period === "DAY" ? "daily" : "monthly"} 3D limit has been reached. New 3D views become available ${new Date(result.resetsAt).toLocaleString()}. Continue in 2D.`);
    }
    throw new Error("Inconsistent allowance response");
  } catch (error) {
    if (error instanceof Google3DLimitError) throw error;
    throw new Error("Rockdev could not check its 3D usage limit. Continue in 2D.");
  }
}

class Google3DLimitError extends Error {}
