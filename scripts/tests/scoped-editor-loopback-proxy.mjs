#!/usr/bin/env node
// Tunnel only the editor's fixed HTTPS hostnames to a disposable local TLS edge.
// No request from this proxy resolves or contacts a public host.
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";

const [listenPortText, edgePortText] = process.argv.slice(2);
assert(process.argv.length === 4,
  "usage: scoped-editor-loopback-proxy.mjs LISTEN_PORT LOCAL_TLS_EDGE_PORT");
const listenPort = Number(listenPortText);
const edgePort = Number(edgePortText);
assert([listenPort, edgePort].every((value) => Number.isInteger(value) && value > 0 && value < 65536));
const allowedHosts = new Set([
  "rockdev.topomare.de", "rockdevdraw.topomare.de", "rockdevphotos.topomare.de",
]);
const server = http.createServer((_request, response) => {
  response.writeHead(403, { "content-type": "text/plain", "cache-control": "no-store" });
  response.end("Only local HTTPS fixture tunnels are permitted.\n");
});
server.on("connect", (request, browserSocket, head) => {
  let target;
  try { target = new URL(`https://${request.url}`); } catch { target = undefined; }
  if (!target || target.port !== "" || !allowedHosts.has(target.hostname) ||
      request.url !== `${target.hostname}:443`) {
    browserSocket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    return;
  }
  const edgeSocket = net.connect({ host: "127.0.0.1", port: edgePort });
  const closeBoth = () => { browserSocket.destroy(); edgeSocket.destroy(); };
  edgeSocket.once("connect", () => {
    browserSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length) edgeSocket.write(head);
    browserSocket.pipe(edgeSocket);
    edgeSocket.pipe(browserSocket);
  });
  edgeSocket.on("error", closeBoth);
  browserSocket.on("error", closeBoth);
  browserSocket.on("close", () => edgeSocket.destroy());
  edgeSocket.on("close", () => browserSocket.destroy());
});
server.listen(listenPort, "127.0.0.1", () => {
  process.stdout.write(`http://127.0.0.1:${listenPort}\n`);
});
