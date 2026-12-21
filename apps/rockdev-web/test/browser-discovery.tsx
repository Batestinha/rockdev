import "../src/ui.css";
import { AppearanceProvider } from "@topomare/ui";
// Development-only component verification. All API calls are intercepted by the
// loopback browser runner; this harness never obtains a production session.
import { useState } from "react";
import { createRoot } from "react-dom/client";

import { DiscoveryCandidateSchema, DiscoveryStatusSchema } from "@topomare/rockdev-contracts";
import { PhotoUploadsProvider } from "../src/PhotoUploads.js";
import { RockdevOfflineProvider } from "../src/RockdevOfflineContext.js";
import { DetectorReviewPanel } from "../src/DetectorReviewPanel.js";
import { DiscoveryLearningHistoryPanel } from "../src/DiscoveryLearningHistory.js";
import {DiscoveryFeedbackSettings} from '../src/DiscoveryFeedbackSettings.js';
import "../src/styles.css";

const payload = await fetch("/__discovery_test__/fixture").then(response => response.json());
const candidate = DiscoveryCandidateSchema.parse(payload.detail);
const status = DiscoveryStatusSchema.parse(payload.status);
const fixture = (window as unknown as { discoveryFixture: Record<string, unknown> }).discoveryFixture = {};
const session = { authenticated: true as const,
  user: { id: "10000000-0000-4000-8000-000000000099", displayName: "Local browser regression actor" } };
const style = document.createElement("style");
style.textContent = "body{margin:0;background:#f5f5f0}main{max-width:920px;margin:auto;padding:20px}article{background:white;border-radius:8px;padding:20px;min-width:0}.verification-notice{padding:12px;background:#e6f4ff;margin-bottom:16px}@media(max-width:480px){main{padding:8px}article{padding:12px}}";
document.head.append(style);

function Harness() {
  const [online, setOnline] = useState(true);
  const [revision, setRevision] = useState(0);
  Object.assign(fixture, { setOnline, revision });
  return <AppearanceProvider app="fixture" theme={document.documentElement.dataset.theme === "dark" ? "dark" : "light"}><RockdevOfflineProvider session={session}><PhotoUploadsProvider><main>
    <div className="verification-notice">Development verification · source-window fixture · saves remain inside this browser proof</div>
    <article>
      <h1>Boulder discovery review</h1>
      <DetectorReviewPanel online={online} status={status} candidate={candidate} embedded
        canReview canTransition canAddPhoto
        onInspect={coordinate => { fixture.located = coordinate; }}
        onPlaceSaved={() => { setRevision(value => value + 1); }}/>
      <h2>Learning history</h2>
      <DiscoveryLearningHistoryPanel revision={revision}/>
      <DiscoveryFeedbackSettings/>
    </article>
  </main></PhotoUploadsProvider></RockdevOfflineProvider></AppearanceProvider>;
}
createRoot(document.getElementById("root")!).render(<Harness/>);
