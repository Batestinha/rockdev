import { open } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";

/**
 * Pull each line from disk. Node's readline async iterator pauses after 1024
 * queued lines and can end before a slow consumer reads the tail. This reader
 * only advances the file when the caller asks for the next line.
 * Line endings match readline with crlfDelay Infinity: split on LF, strip one
 * trailing CR, and do not invent a blank line after a final newline.
 */
export async function* readTextLines(path: string): AsyncGenerator<string> {
  const handle = await open(path, "r");
  const decoder = new StringDecoder("utf8");
  const buffer = Buffer.alloc(64 * 1024);
  let pending = "";
  try {
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      pending += decoder.write(buffer.subarray(0, bytesRead));
      let newline = pending.indexOf("\n");
      while (newline !== -1) {
        let line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        yield line;
        newline = pending.indexOf("\n");
      }
    }
    pending += decoder.end();
    if (pending.length > 0) yield pending.endsWith("\r") ? pending.slice(0, -1) : pending;
  } finally {
    await handle.close();
  }
}
