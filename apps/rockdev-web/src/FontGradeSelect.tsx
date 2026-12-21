import { ComboBox, type ComboBoxProps } from "@topomare/ui";

import {useLanguage} from "./language.js";

export const fontGrades = [
  "Proj", "IV", "IV+", "V", "V+", "6A", "6A+", "6B", "6B+", "6C", "6C+",
  "7A", "7A+", "7B", "7B+", "7C", "7C+", "8A", "8A+", "8B", "8B+", "8C", "8C+", "9A",
] as const;
export type FontGrade = typeof fontGrades[number];
const options = fontGrades.map(value=>({value,label:value}));
type Props = Pick<ComboBoxProps<string|undefined>,"id"|"value"|"onChange"|"onFocus"|"onBlur"|"disabled"|"aria-label">;

export function FontGradeSelect(props:Props){
  const {t}=useLanguage();
  return <ComboBox<string|undefined> {...props} value={props.value||undefined} style={{width:"100%"}} clearable searchable options={options} placeholder={t("Choose a grade")} filter={(search,option)=>String(option?.value??"").toUpperCase().includes(search.trim().toUpperCase())} />;
}
