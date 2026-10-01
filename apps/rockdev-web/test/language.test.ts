import {describe,expect,it} from "vitest";
import {readdir,readFile} from "node:fs/promises";
import path from "node:path";
import ts from "typescript";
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
      const parsed=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
      const inspect=(node:ts.Node):void=>{
        if(ts.isCallExpression(node)&&ts.isIdentifier(node.expression)&&node.expression.text==="t"&&node.arguments[0]){
          const literals:string[]=[];
          const collect=(value:ts.Node):void=>{
            if(ts.isStringLiteral(value)||ts.isNoSubstitutionTemplateLiteral(value))literals.push(value.text);
            else if(ts.isParenthesizedExpression(value))collect(value.expression);
            else if(ts.isConditionalExpression(value)){collect(value.whenTrue);collect(value.whenFalse);}
            else if(ts.isBinaryExpression(value)&&[ts.SyntaxKind.QuestionQuestionToken,ts.SyntaxKind.BarBarToken].includes(value.operatorToken.kind)){
              collect(value.left);collect(value.right);
            }
          };
          collect(node.arguments[0]);
          for(const literal of literals)
            if(/[A-Za-z]/u.test(literal)&&!hasPortugueseTranslation(literal))missing.push(`${file}: ${literal}`);
        }
        ts.forEachChild(node,inspect);
      };
      inspect(parsed);
    }
    expect(missing).toEqual([]);
  });
});
