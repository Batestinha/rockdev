import {describe,expect,it} from "vitest";
import {readdir,readFile} from "node:fs/promises";
import path from "node:path";
import {hasPortugueseTranslation,initialLanguage,languageStorageKey,translate} from "../src/language.js";

describe("RockDev language preference",()=>{
  it("uses the saved language across browser sessions",()=>{
    const storage={getItem:(key:string)=>key===languageStorageKey?"en":null};
    expect(initialLanguage(storage,"pt-PT")).toBe("en");
    expect(initialLanguage({getItem:()=>"pt"},"en-GB")).toBe("pt");
  });

  it("defaults to the browser language and survives blocked storage",()=>{
    expect(initialLanguage(undefined,"pt-BR")).toBe("pt");
    expect(initialLanguage(undefined,"en-US")).toBe("en");
    expect(initialLanguage({getItem:()=>{throw new Error("blocked");}},"pt-PT")).toBe("pt");
  });

  it("translates interface actions and interpolates counts without changing source names",()=>{
    expect(translate("pt","Save this area")).toBe("Guardar esta área");
    expect(translate("pt","{count} rock types selected",{count:3})).toBe("3 tipos de rocha selecionados");
    expect(translate("en","{count} rock types selected",{count:3})).toBe("3 rock types selected");
    expect(translate("pt","Praia da Califórnia")).toBe("Praia da Califórnia");
  });

  it("covers direct UI translation calls",async()=>{
    const source=path.resolve(import.meta.dirname,"../src");
    const files=(await readdir(source)).filter(file=>file.endsWith(".tsx")&&file!=="language.tsx");
    const missing:string[]=[];
    for(const file of files){
      const text=await readFile(path.join(source,file),"utf8");
      for(const match of text.matchAll(/\bt\(["']([^"']+)["']/gu))
        if(!hasPortugueseTranslation(match[1]!))missing.push(`${file}: ${match[1]}`);
    }
    expect(missing).toEqual([]);
  });
});
