import {it,expect} from "vitest";
import {explainGaps} from "./study-gaps";
it("separates gateway failures, exhausted answers and unsent dependent tasks",()=>{
 const layers=[
  {id:"Q01",phase:"Q01",state:"unknown"},
  {id:"D03",phase:"D03",state:"held",reason:"unreadable-author-output"},
  {id:"Summary",phase:"Summary",state:"held",reason:"missing-group"},
  {id:"Q02",phase:"Q02",state:"done"}
 ];
 const result=explainGaps(layers,[{task:"Q01",observation:JSON.stringify({status:502})},
  {task:"D03",observation:JSON.stringify({status:200,finish:"length"})}]);
 expect(result.length).toBe(3);
 expect(result[0]).toContain("HTTP 502");
 expect(result[1]).toContain("giới hạn đầu ra");
 expect(result[2]).toContain("Chưa gửi");
});
