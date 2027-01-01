export const quizRoles:Record<string,string>={
  Q01:"Kiến thức cốt lõi", Q02:"Suy luận theo bài", Q03:"Tổng hợp liên bài",
  Q04:"Tình huống lâm sàng", Q05:"Lâm sàng tổng hợp"
};

export function repeatedExplanation(value:string,explanation?:string){
  if(!explanation?.trim())return false;
  const match=value.trim().match(/^"?explanation"\s*:\s*("(?:[^"\\]|\\.)*")\s*\}?$/u);
  if(!match)return false;
  try{return JSON.parse(match[1])===explanation}catch{return false}
}

export const technicalNote=(s:string)=>/\b[PLF]\d+\b|(?:phương án|đáp án)\s+[A-D]\b|\b[A-D](?:,?\s+(?:và\s+)?[A-D])+\s+(?:đúng|sai)/iu.test(s);

// Only remove a redundant preface when an independent, complete question follows.
// Leave conditions, data and meaningful references alone.
export function learnerStem(s:string){
  const match=s.trim().match(/^(?:(?:dựa (?:trên|vào)|theo)\s+(?:đoạn trích|trích đoạn|đoạn văn|tài liệu|giáo trình|nội dung bài học)(?:\s+(?:trên|đã cho|được cung cấp))?(?:\s+(?:ở\s+)?(?:trang\s+|P)\d+(?:\s*[-–]\s*P?\d+)?)?)\s*[,:]\s*(.+\?)$/iu);
  if(!match||/nêu trên|đoạn (trích|văn)|được đề cập|được nhắc|trong bài|tác giả|trên đây|trường hợp này|ở trên|dưới đây được mô tả/iu.test(match[1]))return s;
  return match[1][0].toLocaleUpperCase("vi")+match[1].slice(1);
}
