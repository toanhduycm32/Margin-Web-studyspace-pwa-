// Use only the tab's short-lived drive.file grant. Send bytes directly to Drive.
// No proxy body limit, no persistent token, no automatic resubmission.
export async function uploadDevicePdf(file: File, grant: string, signal: AbortSignal) {
  if (!file.size || file.size > 250 * 1024 * 1024 ||
      !/^%PDF-/.test(await file.slice(0,5).text()))
    throw Error("Chọn tệp PDF hợp lệ, tối đa 250 MB.");
  const url="https://www.googleapis.com/upload/drive/v3/files?fields=id&uploadType=";
  const auth={Authorization:"Bearer "+grant};
  const metadata=JSON.stringify({name:file.name,mimeType:"application/pdf"});
  const send=async(target:string,options:RequestInit)=>{
    const reply=await fetch(target,{...options,signal,redirect:"error",credentials:"omit",cache:"no-store"});
    if (!reply.ok) throw Error("Drive chưa xác nhận tệp. Kiểm tra Drive trước khi thử lại.");
    return reply;
  };
  let result:Response;
  if(file.size<=5*1024*1024){
    const b="margin_"+crypto.randomUUID();
    const content=new Blob(["--"+b+"\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n",
      metadata,"\r\n--"+b+"\r\nContent-Type: application/pdf\r\n\r\n",file,"\r\n--"+b+"--\r\n"]);
    result=await send(url+"multipart",{method:"POST",body:content,
      headers:{...auth,"Content-Type":"multipart/related; boundary="+b}});
  }else{
    const session=await send(url+"resumable",{method:"POST",body:metadata,headers:{...auth,
      "Content-Type":"application/json; charset=UTF-8","X-Upload-Content-Type":"application/pdf",
      "X-Upload-Content-Length":String(file.size)}});
    const location=session.headers.get("location");
    if(!location || !location.startsWith("https://www.googleapis.com/upload/drive/v3/files?"))
      throw Error("Không mở được lượt tải. Hãy dùng trình chọn Google.");
    // A session URL is a capability. Never redirect it or attach the picker grant.
    const failure=()=>Error("Chưa xác nhận được vị trí tải. Kiểm tra tệp trong Drive trước khi tải lại.");
    const put=(range:string,body:Blob)=>fetch(location,{method:"PUT",body,signal,
      redirect:"error",credentials:"omit",cache:"no-store",
      headers:{"Content-Type":"application/pdf","Content-Range":"bytes "+range+"/"+file.size}});
    const probe=()=>put("*",new Blob([])).catch(()=>{signal.throwIfAborted();throw failure()});
    let offset=0,stalled=false;
    for(;;){
      const end=Math.min(offset+8*1024*1024,file.size);
      let response:Response|undefined;
      try{
        response=await put(offset+"-"+(end-1),file.slice(offset,end));
      }catch{
        signal.throwIfAborted();
      }
      if(!response||response.status>=500||response.status===408||response.status===429||
        (response.status===308&&!response.headers.has("Range"))){
        response=await probe();
      }
      if(response.status===200||response.status===201){result=response;break}
      if(response.status!==308)throw failure();
      // Missing Range can mean no bytes or a CORS-hidden header. Never guess.
      const range=/^bytes=0-(\d+)$/i.exec(response.headers.get("Range")??"");
      if(!range)throw failure();
      const next=Number(range[1])+1;
      if(!Number.isSafeInteger(next)||next<offset||next>end||next>=file.size||next===offset&&stalled)throw failure();
      stalled=next===offset;
      offset=next;
    }
  }
  const {id}=await result.json();
  if(typeof id!=="string" || !/^[a-zA-Z0-9_-]{8,160}$/.test(id))throw Error("Hãy chọn lại tệp đã tải từ Drive.");
  return id;
}
