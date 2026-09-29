// Development-only fixture: real media panel, real providers, synthetic network boundary.
import {createRoot} from "react-dom/client";
import {ConfigProvider} from "antd";
import {RockdevMediaPanel} from "../src/RockdevMediaPanel.js";
import {RockdevOfflineProvider} from "../src/RockdevOfflineContext.js";
import {PhotoUploadsProvider} from "../src/PhotoUploads.js";
import {LanguageProvider} from "../src/language.js";
import "../src/styles.css";
const session={authenticated:true as const,user:{id:"10000000-0000-4000-8000-000000000099",displayName:"Fixture actor"}};
createRoot(document.getElementById("root")!).render(<LanguageProvider><ConfigProvider><RockdevOfflineProvider session={session}>
  <PhotoUploadsProvider><aside className="rockdev-tool-rail" style={{width:350,maxWidth:"100vw"}}>
    <RockdevMediaPanel placeId="10000000-0000-4000-8000-000000000001" compact drawpileClientOrigin="https://drawpile.browser-fixture.invalid" />
  </aside></PhotoUploadsProvider>
</RockdevOfflineProvider></ConfigProvider></LanguageProvider>);
