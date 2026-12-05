import {describe,expect,it} from "vitest";
import {readdir,readFile} from "node:fs/promises";
import path from "node:path";
import ts from "typescript";
import {hasPortugueseTranslation,initialLanguage,languageStorageKey,translate,translateMessage} from "../src/language.js";

describe("RockDev language preference",()=>{
  it("uses the saved language across browser sessions",()=>{
    const storage={getItem:(key:string)=>key===languageStorageKey?"en":null};
    expect(initialLanguage(storage,"pt-PT")).toBe("en");
    expect(initialLanguage({getItem:()=>"pt"},"en-GB")).toBe("pt");
  });

  it("defaults to Portuguese regardless of browser language and survives blocked storage",()=>{
    expect(initialLanguage(undefined,"pt-BR")).toBe("pt");
    expect(initialLanguage(undefined,"en-US")).toBe("pt");
    expect(initialLanguage({getItem:()=>{throw new Error("blocked");}},"pt-PT")).toBe("pt");
  });

  it("translates interface actions and interpolates counts without changing source names",()=>{
    expect(translate("pt","Save this area")).toBe("Guardar esta área");
    expect(translate("pt","{count} rock types selected",{count:3})).toBe("3 tipos de rocha selecionados");
    expect(translate("en","{count} rock types selected",{count:3})).toBe("3 rock types selected");
    expect(translate("pt","Praia da Califórnia")).toBe("Praia da Califórnia");
    expect(translate("pt","GPS unavailable: timeout. You can enter a manual position."))
      .toBe("GPS indisponível: timeout. Pode introduzir uma posição manual.");
    expect(translate("pt","Saved places and queued work are available. Connect to refresh the map."))
      .toBe("Os locais guardados e o trabalho em fila estão disponíveis. Ligue-se para atualizar o mapa.");
    expect(translate("pt","Approach saved.")).toBe("Acesso guardado.");
    expect(translate("pt","Place name saved; projection pending"))
      .toBe("Nome do local guardado; projeção pendente");
    expect(translate("pt","This offline workspace belongs to another Topomare account"))
      .toBe("Este espaço de trabalho offline pertence a outra conta Topomare");
    expect(translateMessage("pt","Unexpected provider failure in English"))
      .toBe("Não foi possível concluir esta ação.");
    expect(translateMessage("en","Unexpected provider failure in English"))
      .toBe("Unexpected provider failure in English");
    expect(translate("pt","Unexpected provider failure in English"))
      .toBe("Unexpected provider failure in English");
  });

  it("localizes import administration controls, cooldowns and error fallbacks",()=>{
    const labels:Record<string,string>={
      "Disable account":"Desativar conta",
      "Temporarily unavailable":"Temporariamente indisponível",
      "Model":"Modelo",
      "Add category":"Adicionar categoria",
    };
    for(const [en,pt] of Object.entries(labels)){
      expect(translate("pt",en)).toBe(pt);
      expect(translate("en",en)).toBe(en);
    }
    expect(translate("pt","Retry in {count} minute",{count:1})).toBe("Tentar novamente dentro de 1 minuto");
    expect(translate("pt","Retry in {count} minutes",{count:2})).toBe("Tentar novamente dentro de 2 minutos");
    expect(translate("en","Retry in {count} minute",{count:1})).toBe("Retry in 1 minute");
    expect(translateMessage("pt","Could not save settings.")).toBe("Não foi possível guardar as definições.");
    expect(translateMessage("pt","Unexpected provider failure")).toBe("Não foi possível concluir esta ação.");
    expect(translateMessage("en","Unexpected provider failure")).toBe("Unexpected provider failure");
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

  it("covers UI messages stored in state before translation",async()=>{
    const source=path.resolve(import.meta.dirname,"../src");
    const files=(await readdir(source)).filter(file=>/\.(?:ts|tsx)$/u.test(file)&&!file.startsWith("language"));
    const setters=new Set(["setError","setStatus","setNotice","setActionStatus","setMessage"]);
    const missing:string[]=[];
    const collect=(value:ts.Node):string[]=>{
      if(ts.isStringLiteral(value)||ts.isNoSubstitutionTemplateLiteral(value))return [value.text];
      if(ts.isTemplateExpression(value))return [value.head.text+value.templateSpans.map((span,index)=>
        `{value${index+1}}${span.literal.text}`).join("")];
      if(ts.isParenthesizedExpression(value))return collect(value.expression);
      if(ts.isConditionalExpression(value))return [...collect(value.whenTrue),...collect(value.whenFalse)];
      if(ts.isBinaryExpression(value)&&[ts.SyntaxKind.QuestionQuestionToken,ts.SyntaxKind.BarBarToken].includes(value.operatorToken.kind))
        return [...collect(value.left),...collect(value.right)];
      return [];
    };
    for(const file of files){
      const text=await readFile(path.join(source,file),"utf8");
      const parsed=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true,file.endsWith("x")?ts.ScriptKind.TSX:ts.ScriptKind.TS);
      const inspect=(node:ts.Node):void=>{
        if(ts.isCallExpression(node)&&ts.isIdentifier(node.expression)&&setters.has(node.expression.text)&&node.arguments[0]){
          for(const literal of collect(node.arguments[0]))
            if(/[A-Za-z]/u.test(literal)&&!hasPortugueseTranslation(literal))missing.push(`${file}: ${literal}`);
        }
        ts.forEachChild(node,inspect);
      };
      inspect(parsed);
    }
    expect(missing).toEqual([]);
  });

  it("uses the localized fallback for dynamic error surfaces",async()=>{
    const source=path.resolve(import.meta.dirname,"../src");
    const files=(await readdir(source)).filter(file=>file.endsWith(".tsx"));
    const unsafe:string[]=[];
    const errorExpression=/^(?:error|actionError|bootstrapError|applicationUpdateError|selection\.error|status\.preview\.failure|s\.reason|source\.stateReason!|\(error\?\?initialError\)!)$/u;
    for(const file of files){
      const text=await readFile(path.join(source,file),"utf8");
      const parsed=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
      const inspect=(node:ts.Node):void=>{
        if(ts.isCallExpression(node)&&ts.isIdentifier(node.expression)&&node.expression.text==="t"&&node.arguments[0]){
          const expression=node.arguments[0].getText(parsed);
          if(errorExpression.test(expression)||/^error\s*\|\|/u.test(expression))unsafe.push(`${file}: ${expression}`);
        }
        ts.forEachChild(node,inspect);
      };
      inspect(parsed);
    }
    expect(unsafe).toEqual([]);
  });
});
