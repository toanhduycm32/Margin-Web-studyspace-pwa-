import {afterEach,expect,it,vi} from "vitest";
import {createHash} from "node:crypto";
import {readAppData} from "./google";
import {uploadDevicePdf} from "../client/device-pdf";

afterEach(()=>vi.unstubAllGlobals());
it.each([true,false])("uses a strong metadata validator only with matching Drive bytes (%s)",async ok=>{
  const str=JSON.stringify({page:1});
  const headers:{etag?:string}={};
  vi.stubGlobal("fetch",async (url:string)=>url.includes("alt=media")?
    new Response(str):Response.json({id:"test_record",md5Checksum:createHash("md5").update(ok?str:"changed").digest("hex")},
    {headers:{etag:'"revision"'}}));
  const get=readAppData("fake","test_record",headers);
  if(ok){expect(await get).toMatchObject({page:1});expect(headers.etag).toBe('"revision"')}
  else{await expect(get).rejects.toMatchObject({status:409});expect(headers.etag).toBeUndefined()}
});
it("only uploads a file with a PDF header after a selection and returns a Drive ID",async()=>{
  const mock=vi.fn(async(_url:string,_init:RequestInit)=>Response.json({id:"synthetic_uploaded"}));
  vi.stubGlobal("fetch",mock);
  const signal=new AbortController().signal;
  await expect(uploadDevicePdf(new File(["not a PDF"],"a.pdf"),"fake",signal)).rejects.toThrow();
  expect(mock).not.toHaveBeenCalled();
  expect(await uploadDevicePdf(new File(["%PDF-sample"],"a.pdf"),"fake",signal)).toBe("synthetic_uploaded");
  const [target,options]=mock.mock.calls[0];
  expect(target).toContain("uploadType=multipart");
  expect(await (options.body as Blob).text()).toContain("%PDF-sample");
});
it.each([true,false])("restricts large uploads to Google Drive and never forwards the grant (%s)",async ok=>{
  const file=new File(["%PDF-",new Uint8Array(5*1024*1024)],"large.pdf");
  const location=ok?"https://www.googleapis.com/upload/drive/v3/files?upload_id=fake":"https://example.org/test";
  const mock=vi.fn(async(url:string,_init:RequestInit)=>url===location?Response.json({id:"synthetic_uploaded"}):new Response(null,{headers:{location}}));
  vi.stubGlobal("fetch",mock);
  const op=uploadDevicePdf(file,"fake",new AbortController().signal);
  if(ok){expect(await op).toBe("synthetic_uploaded");expect(mock.mock.calls[1][1].method).toBe("PUT");
    expect(new Headers(mock.mock.calls[1][1].headers).has("authorization")).toBe(false);}
  else{await expect(op).rejects.toThrow();expect(mock).toHaveBeenCalledTimes(1)}
});
