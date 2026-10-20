import {afterEach,describe,expect,it,vi} from "vitest";
import {loadWorkFeed} from "../src/publication-api.js";
import {loadScanningNotifications} from "../src/scanning-plan-api.js";
import {discoveryJson} from "../src/detector-review-api.js";

// A gateway answering with its HTML error page must surface the status, not the JSON parser's message.
const gatewayPage=()=>new Response("<html><body>502 Bad Gateway</body></html>",{status:502,headers:{"content-type":"text/html"}});
afterEach(()=>vi.unstubAllGlobals());

describe("API helpers facing a gateway error page", () => {
  it.each([
    ["work feed",()=>loadWorkFeed(),/\(502\)/u],
    ["notifications",()=>loadScanningNotifications(),/Scanning request failed/u],
    ["discovery",()=>discoveryJson("/v7/rockdev/detector/status"),/\(502\)/u],
  ])("reports the %s failure without a parse error",async(_name,load,message)=>{
    vi.stubGlobal("fetch",vi.fn(async()=>gatewayPage()));
    const error=await load().then(()=>undefined,(caught:unknown)=>caught as Error);
    expect(error).toBeInstanceOf(Error);
    expect(error?.message).toMatch(message);
    expect(error?.message).not.toMatch(/JSON|Unexpected token|unexpected character/u);
  });
});
