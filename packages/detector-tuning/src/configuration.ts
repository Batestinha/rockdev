import { CLIFF_TOE_APRON_V1_PARAMETERS as parameters, RockdevCliffToeApronConfigurationSchema,
  type RockdevCliffToeApronConfiguration, type RockdevDetectorParameter } from "@topomare/rockdev-contracts";

export function parameterValue(configuration: RockdevCliffToeApronConfiguration, parameter: RockdevDetectorParameter): number | null {
  let value: unknown = configuration;
  for (const part of parameter.path.split(".")) value = (value as Record<string, unknown>)[part];
  if (value !== null && typeof value !== "number") throw new Error("tuning_configuration_parameter_invalid");
  return value;
}
function set(configuration: RockdevCliffToeApronConfiguration, parameter: RockdevDetectorParameter, value: number | null): void {
  const path = parameter.path.split("."); let target = configuration as unknown as Record<string, unknown>;
  for (const key of path.slice(0, -1)) target = target[key] as Record<string, unknown>;
  target[path.at(-1)!] = value;
}
function quantize(value: number, parameter: RockdevDetectorParameter): number {
  return Number(Math.max(parameter.min, Math.min(parameter.max, Math.round(value / parameter.step) * parameter.step)).toFixed(2));
}

export function tuningConfigurationDistance(configuration: RockdevCliffToeApronConfiguration, incumbent: RockdevCliffToeApronConfiguration): number {
  return parameters.reduce((distance, parameter) => {
    const left = parameterValue(configuration, parameter), right = parameterValue(incumbent, parameter);
    // Enabling/disabling an optional field is one editor operation; null has no numerical distance.
    return distance + (left === null || right === null ? left === right ? 0 : 1 : Math.abs(left - right) / parameter.step);
  }, 0);
}

export function breedTuningConfiguration(
  left: RockdevCliffToeApronConfiguration, right: RockdevCliffToeApronConfiguration,
  forcedParameter: number, random: () => number,
): RockdevCliffToeApronConfiguration {
  const child = structuredClone(left);
  for (const parameter of parameters) {
    const value = parameterValue(random() < 0.5 ? left : right, parameter);
    set(child, parameter, value === null ? null : quantize(value, parameter));
  }
  const weights = Object.keys(child.weights) as (keyof typeof child.weights)[];
  const total = weights.reduce((sum, key) => sum + child.weights[key], 0);
  if (total === 0) child.weights = { ...left.weights };
  else {
    const fractions = weights.map(key => ({ key, exact: child.weights[key] * 100 / total }));
    for (const item of fractions) child.weights[item.key] = Math.floor(item.exact);
    let remainder = 100 - weights.reduce((sum, key) => sum + child.weights[key], 0);
    fractions.sort((a, b) => (b.exact - Math.floor(b.exact)) - (a.exact - Math.floor(a.exact)) || weights.indexOf(a.key) - weights.indexOf(b.key));
    for (const item of fractions) if (remainder-- > 0) child.weights[item.key]++;
  }
  parameters.forEach((parameter, index) => {
    if (index !== forcedParameter % parameters.length && random() >= 1 / parameters.length) return;
    const value = parameterValue(child, parameter);
    if (parameter.path.startsWith("weights.")) {
      const key = parameter.path.split(".")[1]! as keyof typeof child.weights;
      const choices = weights.filter(other => other !== key && child.weights[other] + child.weights[key] > 0);
      const other = choices[Math.floor(random() * choices.length)]!;
      const increase = child.weights[other] > 0 && (child.weights[key] === 0 || random() < 0.5);
      const amount = 1 + Math.floor(random() * (increase ? child.weights[other] : child.weights[key]));
      child.weights[key] += increase ? amount : -amount; child.weights[other] += increase ? -amount : amount;
    } else if (parameter.nullable && value !== null && random() < 0.2) set(child, parameter, null);
    else {
      let next = quantize(parameter.min + random() * (parameter.max - parameter.min), parameter);
      if (next === value) next = quantize(next + (next < parameter.max ? parameter.step : -parameter.step), parameter);
      set(child, parameter, next);
    }
  });
  if (child.descent.minimumTraceMetres >= child.descent.maximumTraceMetres) {
    child.descent.minimumTraceMetres = Math.min(child.descent.minimumTraceMetres, 499);
    child.descent.maximumTraceMetres = child.descent.minimumTraceMetres + 1;
  }
  child.access.fullScoreThroughMetres = Math.min(child.access.fullScoreThroughMetres, 19_999);
  child.access.zeroScoreAtMetres = Math.max(child.access.zeroScoreAtMetres, child.access.fullScoreThroughMetres + 1);
  if (child.access.hardMaximumMetres !== null) child.access.hardMaximumMetres = Math.max(child.access.hardMaximumMetres, child.access.zeroScoreAtMetres + 1);
  return RockdevCliffToeApronConfigurationSchema.parse(child);
}
