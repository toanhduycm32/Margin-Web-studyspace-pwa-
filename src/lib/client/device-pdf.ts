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
    result=await send(location,{method:"PUT",headers:{"Content-Type":"application/pdf"},body:file});
  }
  const {id}=await result.json();
  if(typeof id!=="string" || !/^[a-zA-Z0-9_-]{8,160}$/.test(id))throw Error("Hãy chọn lại tệp đã tải từ Drive.");
  return id;
}
