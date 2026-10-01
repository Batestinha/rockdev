import {Select} from "antd";
import {useLanguage, type RockdevLanguage} from "./language.js";

export function LanguageSelector() {
  const {language,setLanguage,t}=useLanguage();
  return <Select<RockdevLanguage> aria-label={t("Language")} title={t("Language")} size="small"
    value={language} style={{width:112}} onChange={setLanguage}
    options={[{value:"en",label:t("English")},{value:"pt",label:t("Português")}]}/>;
}
