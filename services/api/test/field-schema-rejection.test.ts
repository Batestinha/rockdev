import {DatabaseSync} from "node:sqlite";
import {describe,expect,it} from "vitest";
import {fieldSchemaRejection,TerminalPublicationError} from "../src/rockdev/mergin-offline-publisher.js";

const refused=(sql:string)=>{
  const database=new DatabaseSync(":memory:");
  database.exec("CREATE TABLE problems(stable_code text NOT NULL CHECK (stable_code GLOB 'R[0-9][0-9][0-9]*'),name text)");
  try{database.exec(sql);return undefined;}catch(error){return error;}finally{database.close();}
};

describe("field schema rejections",()=>{
  it("fails a snapshot the GeoPackage CHECK constraint refuses for good",()=>{
    const error=fieldSchemaRejection(refused("INSERT INTO problems VALUES('238e69c1-fe96-50f6-a998-a4e74b872215','x')"));
    expect(error).toBeInstanceOf(TerminalPublicationError);
    expect((error as TerminalPublicationError).code).toBe("field_schema_rejected");
  });
  it("fails a NOT NULL refusal for good",()=>{
    expect(fieldSchemaRejection(refused("INSERT INTO problems VALUES(NULL,'x')"))).toBeInstanceOf(TerminalPublicationError);
  });
  it("keeps any other error retryable",()=>{
    const other=refused("INSERT INTO missing VALUES(1)");
    expect(fieldSchemaRejection(other)).toBe(other);
    const plain=new Error("network");
    expect(fieldSchemaRejection(plain)).toBe(plain);
  });
});
