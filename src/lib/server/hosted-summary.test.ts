import {expect,it} from "vitest";
import {summaryPrefix} from "./catalog-v7-direct";
import {envelope} from "./catalog-v7-wire";

it("recovers completed summary paragraphs only, even if the last string contains brackets",()=>{
  const first={text:'A } "B" [C]',sources:["P1","P2"]};
  const second={text:"D",sources:["P3"]};
  const start=JSON.stringify({parts:[first,second]}).slice(0,-2);
  for(const cut of [",",", {",', {"text":"chưa xong',', {"text":"E","sources":["P4"']){
    expect(envelope(summaryPrefix(start+cut))).toEqual({parts:[first,second]});
  }
});
it("never turns a stray text, a repeated key or a quiz prefix into a summary",()=>{
  for(const sample of ['{"items":[{"text":"A"},','{"object":{"parts":[{"text":"A"},',
    '{"parts":[{"text":"X","text":"Y"},','{"parts":[{"text":"A",','{"parts":[{"text":"A"}oops',
    '{"parts":[{"text":"A"}],"parts":[{"text":"other"},']){
    expect(()=>envelope(summaryPrefix(sample))).toThrow();
  }
});
