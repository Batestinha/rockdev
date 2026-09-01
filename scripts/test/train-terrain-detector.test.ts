import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import {
  RockdevCompactCnnModelSchema,
  RockdevTerrainChannelsSchema,
  rockdevCompactCnnProbability,
} from "@topomare/rockdev-contracts";
import { describe, expect, it } from "vitest";

const trainerPath = resolve("scripts/train-terrain-detector.py");
const numpyAvailable = spawnSync("python3", ["-c", "import numpy"], {
  stdio: "ignore",
}).status === 0;

function runPython(source: string, input: unknown): string {
  const result = spawnSync("python3", ["-c", source, trainerPath], {
    input: JSON.stringify(input),
    encoding: "utf8",
    timeout: 30_000,
    env: {
      PATH: process.env.PATH,
      LANG: "C.UTF-8",
      LC_ALL: "C.UTF-8",
      PYTHONHASHSEED: "0",
    },
  });
  if (result.status !== 0) {
    throw new Error(`Python detector fixture failed: ${result.stderr.slice(0, 2_000)}`);
  }
  return result.stdout.trim();
}

describe.skipIf(!numpyAvailable)("deterministic NumPy terrain trainer", () => {
  it("keeps Python and TypeScript compact-CNN scores in parity", () => {
    const channels = RockdevTerrainChannelsSchema.parse(Object.fromEntries(
      ["slope", "roughness", "localRelief", "curvature"].map((channel, channelIndex) => [
        channel,
        Array.from({ length: 256 }, (_, index) =>
          Math.sin((index + 1) * (channelIndex + 1)) * 0.75),
      ]),
    ));
    const model = RockdevCompactCnnModelSchema.parse({
      schemaVersion: 1,
      contract: "topomare.rockdev.terrain-cnn.v1",
      modelVersion: "parity-fixture",
      inputSize: 16,
      channelOrder: ["slope", "roughness", "localRelief", "curvature"],
      filters: Array.from({ length: 8 }, (_, filterIndex) => ({
        bias: (filterIndex - 3) / 100,
        kernels: Object.fromEntries(
          ["slope", "roughness", "localRelief", "curvature"].map(
            (channel, channelIndex) => [
              channel,
              Array.from({ length: 9 }, (_, index) =>
                ((filterIndex + 1) * (channelIndex + 2) * (index - 4)) / 1_000),
            ],
          ),
        ),
      })),
      denseWeights: Array.from({ length: 8 }, (_, index) => (index - 3.5) / 10),
      denseBias: -0.07,
    });
    const python = Number(runPython(String.raw`
import importlib.util, json, pathlib, sys
spec = importlib.util.spec_from_file_location("rockdev_trainer", pathlib.Path(sys.argv[1]))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
document = json.load(sys.stdin)
model = document["model"]
channels = document["channels"]
inputs = module.np.asarray([[
    channels[channel] for channel in module.CHANNELS
]], dtype=module.np.float64).reshape((1, 4, 16, 16))
kernels = module.np.asarray([[
    detector_filter["kernels"][channel] for channel in module.CHANNELS
] for detector_filter in model["filters"]], dtype=module.np.float64).reshape((8, 4, 3, 3))
bias = module.np.asarray([item["bias"] for item in model["filters"]], dtype=module.np.float64)
dense = module.np.asarray(model["denseWeights"], dtype=module.np.float64)
dense_bias = module.np.asarray([model["denseBias"]], dtype=module.np.float64)
print(repr(float(module.forward(inputs, kernels, bias, dense, dense_bias)[0][0])))
`, { model, channels }));
    expect(python).toBeCloseTo(rockdevCompactCnnProbability(model, channels), 12);
  });

  it("repeats training bit-for-bit for the same snapshot seed", () => {
    const deterministic = JSON.parse(runPython(String.raw`
import importlib.util, json, pathlib, sys
spec = importlib.util.spec_from_file_location("rockdev_trainer", pathlib.Path(sys.argv[1]))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
snapshot = json.load(sys.stdin)
first, first_holdout = module.train(snapshot)
second, second_holdout = module.train(snapshot)
equal = all(module.np.array_equal(first[key], second[key]) for key in (
    "kernels", "filterBias", "dense", "denseBias"
))
print(json.dumps({"equal": equal, "holdoutEqual": first_holdout == second_holdout,
                  "seed": first["seed"]}))
`, {
      snapshotSha256: "01234567" + "0".repeat(56),
      items: Array.from({ length: 12 }, (_, index) => ({
        truth: index % 2 === 0,
        partition: index < 8 ? "TRAIN" : "HOLDOUT",
        channels: Object.fromEntries(
          ["slope", "roughness", "localRelief", "curvature"].map(
            (channel, channelIndex) => [
              channel,
              Array.from({ length: 256 }, (_, cell) =>
                Math.sin((index + 1) * (channelIndex + 1) * (cell + 1)) * 0.5),
            ],
          ),
        ),
      })),
    })) as { equal: boolean; holdoutEqual: boolean; seed: number };
    expect(deterministic).toEqual({
      equal: true,
      holdoutEqual: true,
      seed: 0x0123_4567,
    });
  }, 30_000);
});
