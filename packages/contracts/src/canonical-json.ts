/** Canonical JSON shared with RockDB's versioned provider contracts. */
export function canonicalJson(value: unknown): string {
  const chunks: string[] = [];
  writeCanonicalJson(value, chunk => chunks.push(chunk));
  return chunks.join("");
}

/** Write the same UTF-8 input in chunks, keeping large workspace hashes independent of a second full JSON string. */
export function writeCanonicalJson(value: unknown, write: (chunk: string) => void): void {
  let buffer = "";
  function append(text: string) {
    buffer += text;
    if (buffer.length >= 16_384) {
      write(buffer);
      buffer = "";
    }
  }
  if (!writeValue(value, false, "", append)) throw new TypeError("value is not representable as JSON");
  if (buffer) write(buffer);
}

/** A property prefix is emitted only when the value (including a toJSON result) is representable. */
function writeValue(value: unknown, arrayEntry: boolean, prefix: string, append: (text: string) => void): boolean {
  if (value === null) {
    append(prefix + "null");
  } else if (typeof value === "string") {
    assertUnicodeScalarString(value);
    append(prefix + JSON.stringify(value));
  } else if (typeof value === "boolean") {
    append(prefix + (value ? "true" : "false"));
  } else if (typeof value === "number") {
    append(prefix + canonicalNumber(value));
  } else if (typeof value === "bigint") {
    throw new TypeError("bigint is not representable as JSON");
  } else if (Array.isArray(value)) {
    append(prefix + "[");
    const length = value.length;
    for (let index = 0; index < length; index++) {
      if (index) append(",");
      if (index in value) writeValue(value[index], true, "", append);
    }
    append("]");
  } else if (typeof value === "object") {
    const toJSON = (value as {toJSON?: unknown}).toJSON;
    if (typeof toJSON === "function") return writeValue(toJSON.call(value), arrayEntry, prefix, append);
    append(prefix + "{");
    let separator = "";
    const entries = Object.entries(value).sort(([left], [right]) => compareUnicodeScalars(left, right));
    for (const [key, entry] of entries) {
      assertUnicodeScalarString(key);
      if (writeValue(entry, false, separator + JSON.stringify(key) + ":", append)) separator = ",";
    }
    append("}");
  } else {
    if (!arrayEntry) return false;
    append(prefix + "null");
  }
  return true;
}

function compareUnicodeScalars(left: string, right: string): number {
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    const a = left.codePointAt(i)!;
    const b = right.codePointAt(j)!;
    if (a !== b) return a - b;
    i += a > 0xffff ? 2 : 1;
    j += b > 0xffff ? 2 : 1;
  }
  return (left.length - i) - (right.length - j);
}

function assertUnicodeScalarString(value: string): void {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        throw new TypeError("unpaired surrogate is not valid UTF-8 JSON");
      }
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      throw new TypeError("unpaired surrogate is not valid UTF-8 JSON");
    }
  }
}

function canonicalNumber(value: number): string {
  if (!Number.isFinite(value)) throw new TypeError("non-finite number is not valid JSON");
  if (Object.is(value, -0)) return "0";
  const text = String(value);
  const exponentIndex = text.search(/[eE]/u);
  if (exponentIndex < 0) return text;
  const coefficient = text.slice(0, exponentIndex);
  const exponent = Number(text.slice(exponentIndex + 1));
  const negative = coefficient.startsWith("-");
  const unsigned = negative ? coefficient.slice(1) : coefficient;
  const decimalIndex = unsigned.indexOf(".");
  const integerDigits = decimalIndex < 0 ? unsigned.length : decimalIndex;
  const digits = unsigned.replace(".", "");
  const targetDecimalIndex = integerDigits + exponent;
  let expanded: string;
  if (targetDecimalIndex <= 0) {
    expanded = `0.${"0".repeat(-targetDecimalIndex)}${digits}`;
  } else if (targetDecimalIndex >= digits.length) {
    expanded = `${digits}${"0".repeat(targetDecimalIndex - digits.length)}`;
  } else {
    expanded = `${digits.slice(0, targetDecimalIndex)}.${digits.slice(targetDecimalIndex)}`;
  }
  return negative ? `-${expanded}` : expanded;
}
