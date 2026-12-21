import { ComboBox, Space } from "@topomare/ui";

import { useWorkspacePreferences } from "./use-workspace-preferences.js";
import { publishPreferences } from "./workspace-preferences.js";

export function WorkspacePreferences() {
  const { theme, language } = useWorkspacePreferences();
  return <Space wrap size="small" className="workspace-preferences">
    <ComboBox aria-label={language === "pt" ? "Tema" : "Theme"} value={theme} style={{ minWidth: 106 }} onChange={theme => publishPreferences({ theme })} options={[{ value: "dark", label: language === "pt" ? "Escuro" : "Dark" }, { value: "light", label: language === "pt" ? "Claro" : "Light" }]} />
    <ComboBox aria-label={language === "pt" ? "Idioma" : "Language"} value={language} style={{ minWidth: 122 }} onChange={language => publishPreferences({ language })} options={[{ value: "pt", label: "Português" }, { value: "en", label: "English" }]} />
  </Space>;
}
