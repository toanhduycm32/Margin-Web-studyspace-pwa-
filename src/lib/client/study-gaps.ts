export type JobState={id:string;phase:string;state:string;reason?:string};
export type Attempt={task:string;observation?:string|null;intent?:number|null};
export function explainGaps(layers:JobState[],attempts:Attempt[]){
  const last=new Map(attempts.map(row=>[row.task,row]));
  const lines:string[]=[];
  for(const task of layers){
    if(!["unknown","failed","held"].includes(task.state))continue;
    const row=last.get(task.id);
    let status:number|undefined,finish:string|undefined;
    try{
      const data=JSON.parse(row?.observation??"null");
      if(Number.isInteger(data?.status))status=data.status;
      if(typeof data?.finish==="string")finish=data.finish;
    }catch{ /* Old journals may have no provider metadata. */ }
    const reason=task.reason==="missing-group"&&!row?.intent?
      "Chưa gửi yêu cầu tóm tắt vì thiếu nội dung đọc hiểu của bài.":
      finish==="length"?"Model dừng ở giới hạn đầu ra. Margin chưa nhận được kết quả đọc được cho tác vụ này.":
      task.state==="unknown"?"Chưa xác nhận được kết quả. Margin giữ tiến độ và không tự gửi lại.":
      task.reason==="unreadable-author-output"?"Phản hồi không có dữ liệu mà Margin đọc được.":
      "Chưa hoàn thành. Xem chi tiết trong Journal.";
    lines.push([task.id,status?"HTTP "+status:"",reason].filter(Boolean).join(" · "));
  }
  return lines;
}
