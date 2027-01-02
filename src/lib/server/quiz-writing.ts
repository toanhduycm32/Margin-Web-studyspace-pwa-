import type {Role} from "./autonomous-study-provider";

// Synthetic examples teach the decision and the traps. Only one travels with a batch.
const examples:Record<Role,string>={
  Q01:"Một mục. Kiểm tra thuộc tính phân biệt hoặc ngoại lệ. Giả sử mẫu còn hiệu lực dưới 5 phút. Hỏi ‘Ở những thời điểm nào mẫu còn hiệu lực?’ Các mốc 4, 5, 4,5 và 6 phút. Chỉ 4 và 4,5 đúng vì 5 đã chạm biên. Không đổi ‘dưới’ thành ‘tối đa’.",
  Q02:"Một bài. Đổi một điều kiện, giữ các điều kiện khác cố định và suy ra hệ quả. Giả sử van chỉ mở khi áp lực vượt 8, đèn sáng khi van mở. Hỏi ‘Áp lực từ 7 tăng tới 8. Trạng thái nào xuất hiện?’ Van đóng và đèn tắt đúng. Van mở và đèn sáng sai vì chưa vượt ngưỡng. Dùng cơ chế thực, tránh các cặp đối lập dễ đoán.",
  Q03:"Ít nhất hai bài cùng cần thiết cho một quyết định. Giả sử chỉ dùng máy đã hiệu chuẩn và nhận số đo từ 8. Hỏi ‘Những mẫu nào đủ điều kiện nhận?’ Bốn mẫu lần lượt có số đo 9 chưa chuẩn, 8 đã chuẩn, 7 đã chuẩn, 9 đã chuẩn. Nhận hai mẫu đã chuẩn đạt ngưỡng. Bỏ một quy tắc sẽ nhận nhầm thêm mẫu.",
  Q04:"Một bài. Viết ca lâm sàng có đối tượng, diễn tiến và dấu hiệu phân biệt. Giả sử X gây đau thoáng qua, Y gây đau dai dẳng. Hỏi ‘Người bệnh hết đau ngay khi hết kích thích. Những nhận định nào phù hợp?’ Chọn hai hệ quả độc lập có căn cứ. Đổi sang đau kéo dài phải làm thay đổi khóa. Tránh nêu chẩn đoán cần tìm trong ca.",
  Q05:"Ca lâm sàng cần ít nhất hai bài. Ví dụ giả, can thiệp X có tiêu chí tuổi và chống chỉ định Z. Hỏi ‘Người bệnh đủ tuổi nhưng đang có Z. Những nhận định nào phù hợp khi cân nhắc X?’ Phân biệt đạt tiêu chí tuổi với đủ điều kiện can thiệp. Bỏ Z hoặc đổi tuổi phải làm thay đổi ít nhất một lựa chọn đúng. Không tự thêm khuyến cáo."
};

export function quizWriting(role:Role,ids:string[]){
  return [
    "Output Gate og1 · "+role+" · Viết "+ids.length+" câu độc lập theo thứ tự ids. Mỗi ID xuất hiện đúng một lần. Mỗi câu kiểm tra một trọng tâm khác. Tự sửa tại chỗ trước khi trả trong cùng lượt, giữ nguyên ID.",
    "Viết như đề thi thật. Câu hỏi trực tiếp có chủ thể, đủ dữ kiện, điều kiện và một yêu cầu rõ ràng, kết thúc bằng dấu hỏi. Người học không nhìn thấy tài liệu. Giấu PDF và tất cả tiêu đề đi, nếu câu còn phụ thuộc vào đoạn nào đó thì viết lại bằng kiến thức hoặc tình huống cụ thể.",
    "Cấm hỏi nội dung đoạn trích, bài nào, trang nào hoặc mở đầu bằng ‘dựa trên’, ‘theo tài liệu’, ‘kết hợp bài’. Không đưa số trang, tên bài dùng để dẫn nguồn, mã P/L/F, ID hay thứ tự đáp án vào stem, text, rationale, explanation. Chỉ ghi mã P thật trong sources của từng phương án.",
    "Ví dụ giả chỉ hướng dẫn cách thiết kế, không dùng dữ kiện này cho bộ đề. "+examples[role],
    "Bốn lựa chọn đồng dạng, chính xác hai hoặc ba đúng. Viết cả bốn thành các đối tượng riêng có cờ correct kiểu boolean. Kiểm đếm lại các cờ. Nếu chỉ một đúng, sửa nội dung phương án trước khi đặt lại khóa. Không lật cờ tùy tiện. Nhiễu sát nghĩa do nhầm điều kiện, cơ chế hoặc ngoại lệ, độ dài tương đương. Không lộ đáp án trong đề.",
    "Tự giải từng câu bằng nguyên văn đã cấp. Kiểm từng lựa chọn kể cả nhiễu về đối tượng, thời điểm, chiều suy luận, dấu biên, đơn vị, điều kiện cần và đủ. rationale nêu lý do cụ thể. explanation giải thích cơ chế chung, độc lập với thứ tự khi tráo. Thiếu căn cứ thì thu hẹp phát biểu hoặc ghi rõ giới hạn, giữ đủ câu. Không bịa nguồn.",
    'Chỉ trả JSON {"items":[{"id":"…","stem":"…?","complexity":"…","options":[{"text":"…","correct":true,"rationale":"…","sources":["P1"]},{"text":"…","correct":false,"rationale":"…","sources":["P2"]},{"text":"…","correct":false,"rationale":"…","sources":["P1"]},{"text":"…","correct":true,"rationale":"…","sources":["P2"]}],"explanation":"…"}]}. Thay mọi giá trị mẫu. Đóng mảng options trước explanation. Kiểm lại từng ID và cấu trúc trước khi in một lần.'
  ];
}

// The evidence below is fictional and stays outside the learner's bank.
const lessons:Record<Role,{rules:string[];stem:string;explanation:string;choices:[string,boolean,string,number[]][];test:string}>={
  Q01:{
    rules:["Mẫu T hợp lệ dưới 5 phút tính từ khi lấy."],
    stem:"Các mẫu T được bảo quản giống nhau. Những mẫu nào còn hợp lệ khi xét thời gian từ lúc lấy đến lúc đo?",
    explanation:"Thời gian tính từ lúc lấy và không được chạm mốc 5 phút.",
    choices:[["Đo sau 4 phút",true,"4 nhỏ hơn 5",[1]],["Đo sau 5 phút",false,"Đúng 5 đã chạm biên",[1]],
      ["Đo sau 4,5 phút",true,"4,5 vẫn dưới 5",[1]],["Đo sau 6 phút",false,"6 vượt biên",[1]]],
    test:"Một mục. Thử đổi dưới thành tối đa, mốc 5 sẽ được nhận. Kiểm đơn vị và ngoại lệ."
  },
  Q02:{
    rules:["Ở trạng thái ổn định van V mở khi và chỉ khi áp lực vượt 8 kPa. Đèn báo sáng khi và chỉ khi van mở."],
    stem:"Áp lực trên van V tăng từ 7 lên 8 rồi lên 9 kPa. Hệ ổn định sau mỗi lần tăng. Những mô tả nào đúng?",
    explanation:"Áp lực quyết định van, van quyết định đèn.",
    choices:[["Ở 7 kPa đèn sáng",false,"Áp lực thấp nên van đóng và đèn tắt",[1]],
      ["Ở 8 kPa van đóng",true,"Chưa vượt ngưỡng mở",[1]],["Ở 8 kPa đèn tắt",true,"Van đóng nên đèn không sáng",[1]],
      ["Ở 9 kPa đèn sáng",true,"Vượt ngưỡng làm van mở và đèn sáng",[1]]],
    test:"Một bài. Kiểm chiều cơ chế. Nếu chỉ biết van mở kéo theo đèn sáng thì khi van đóng không thể suy ra đèn tắt."
  },
  Q03:{
    rules:["Chỉ chấp nhận số đo từ máy đã hiệu chuẩn.","Với máy hợp lệ, nhận mẫu khi và chỉ khi số đo từ 8 đơn vị."],
    stem:"Phòng đo xét trạng thái hiệu chuẩn và số đo cùng đơn vị. Những mẫu nào thỏa cả hai tiêu chuẩn nhận?",
    explanation:"Phải đồng thời đạt điều kiện máy và ngưỡng nhận.",
    choices:[["Chưa hiệu chuẩn, đo 9",false,"Đủ ngưỡng nhưng máy chưa hợp lệ",[1,2]],
      ["Đã hiệu chuẩn, đo 8",true,"Máy hợp lệ và đúng biên nhận",[1,2]],
      ["Đã hiệu chuẩn, đo 7",false,"Máy hợp lệ nhưng thấp hơn ngưỡng",[1,2]],
      ["Đã hiệu chuẩn, đo 9",true,"Máy hợp lệ và vượt ngưỡng",[1,2]]],
    test:"Một quyết định cần ít nhất hai bài. Bỏ từng bài phải mất căn cứ giải đủ. Đổi từ 8 thành trên 8 làm mẫu đúng biên bị loại."
  },
  Q04:{
    rules:["Thang giả lập R phân đau hết ngay khi ngừng kích thích vào nhóm X, còn đau ít nhất 2 phút vào nhóm Y. Nhóm X ghi mã 3 và hẹn lượt ngắn. Nhóm Y ghi mã 6 và hẹn lượt dài. Chỉ đánh dấu tái diễn nếu có ít nhất hai cơn."],
    stem:"Người bệnh số 12 lần đầu đau khi thử kích thích. Cơn đau kéo dài 3 phút sau khi ngừng. Những nhận định nào phù hợp với thang R?",
    explanation:"Thời gian đau sau thử quyết định phân nhóm và mã.",
    choices:[["Diễn tiến thuộc nhóm Y",true,"Đau còn quá hai phút",[1]],["Hẹn lượt ngắn",false,"Đau không hết ngay nên không thuộc nhóm X",[1]],
      ["Đánh dấu tái diễn",false,"Đây là cơn đầu tiên",[1]],["Phiếu cần ghi mã 6",true,"Nhóm đau kéo dài dùng mã 6",[1]]],
    test:"Ca lâm sàng trong một bài. Đổi sang hết đau ngay thì đổi nhóm và mã. Đổi số phiếu không đổi khóa. Dùng các nhận định độc lập, tránh cặp loại trừ dễ đoán."
  },
  Q05:{
    rules:["Ở ca ổn định, thang giả lập S cho xét nhánh M và N từ 18 tuổi, nhánh K từ 21 tuổi.","Trong các nhánh đủ tuổi, dấu Z loại M. N và K không có ngoại lệ khác. Ghi các nhánh còn lại. Đánh dấu xét lại nếu còn từ hai nhánh."],
    stem:"Người bệnh 20 tuổi đã ổn định sau theo dõi, hiện có dấu Z. Khi lập phiếu S, những nhận định nào đúng?",
    explanation:"Xét tuổi trước, sau đó áp dụng ngoại lệ.",
    choices:[["Ghi nhánh M",false,"Đủ tuổi nhưng dấu Z loại M",[1,2]],["Ghi nhánh N",true,"Đủ tuổi và Z không loại N",[1,2]],
      ["Loại K vì tuổi",true,"Chưa tới mốc 21",[1]],["Đánh dấu xét lại",false,"Chỉ N còn phù hợp",[1,2]]],
    test:"Ca lâm sàng cần ít nhất hai bài. Bỏ quy tắc tuổi hoặc ngoại lệ đều không giải đủ. Bỏ dấu Z thì ghi thêm M và đánh dấu xét lại. Đổi tên người bệnh phải giữ khóa."
  }
};
export function standaloneWriting(role:Role,ids:string[]){
  const {rules,stem,choices,test}=lessons[role];
  const example={stem,options:choices.map(([text,correct,rationale,refs])=>({
    text,correct,rationale,sources:refs.map(n=>"P"+n)
  })),explanation:lessons[role].explanation};
  return [
    "Output Gate og1 · "+role+" · Viết "+ids.length+" câu theo đúng thứ tự ids, mỗi ID một lần và một trọng tâm khác. Tự giải và sửa trong cùng lượt trước khi xuất.",
    "Người học không nhìn thấy tài liệu. Nêu chủ thể, dữ kiện quyết định, thời điểm, điều kiện và câu hỏi trực tiếp. Nếu cần đọc bảng hay đoạn, chèn phần cần thiết. Giữ kiến thức cần nhớ cho người học. Không nêu sẵn kết luận. Thay lời dẫn trống bằng dữ kiện, giữ điều kiện có nghĩa như ‘Dựa trên áp lực đã đo’.",
    "Ví dụ giả, không dùng lại dữ liệu hay mã. "+rules.map((r,i)=>"P"+(i+1)+" "+r).join(" "),
    JSON.stringify(example),test,
    "Chỉ dùng tiền đề đã so với nguyên văn. Kiểm missing, omittedFacts, omittedLinks và early. Không tuyên bố đã bao quát phần thiếu hay suy rằng không có ngoại lệ. Thu hẹp hoặc đổi câu hỏi đúng vai và ID, ghi giới hạn trong explanation.",
    "Tự bác từng lựa chọn bằng nguồn. Kiểm đối tượng, cơ chế, thời điểm, đơn vị, dấu biên, ngoại lệ và chiều cần đủ. Bốn lựa chọn đồng dạng, chính xác hai hoặc ba đúng. Nếu sai số lượng hãy viết lại theo căn cứ rồi giải lại, không đảo cờ để đủ số. Nhiễu sát nghĩa, độ dài tương đương.",
    'Chỉ trả JSON {"items":[…]}. Mỗi item gồm id, stem có dấu hỏi, complexity, options (bốn object, correct boolean), explanation ngoài mảng. Giải thích theo nội dung kể cả nhiễu vì thứ tự sẽ tráo. Chỉ ghi mã P thật trong sources của từng lựa chọn. Không lộ ID, mã nguồn, tên bài dẫn chiếu hay chữ cái đáp án trong lời văn. Kiểm lại từng khóa, từng ID rồi in một lần, không in nháp.'
  ];
}

export const adjacentWarning="omittedAdjacent đếm ý kề thiếu nguyên văn do giới hạn gói. adjacentNotes nếu có chỉ là ghi chú D03 cho các ID tương ứng, không dùng làm căn cứ hay trích dẫn. Nếu phần thiếu có thể đổi kết luận, dùng dấu hiệu phân biệt khác đủ nguồn của đúng liên hệ hoặc nêu rõ giới hạn trong explanation. Không suy rằng không có ngoại lệ.";

export function mappedWriting(role:Role,ids:string[]){
  const cross=role==="Q03"||role==="Q05";
  return [
    ...standaloneWriting(role,ids).slice(0,-1),
    ...(cross?[
      "Tìm trong decisions đúng mục có id trùng ID được giao. Giải một quyết định duy nhất bằng điều kiện, các tiền đề evidence thuộc ít nhất hai bài L và đoạn gốc P, kể cả qualifications. Không đổi liên hệ giữa các ID.",
      "Nếu nhiều ID dùng chung liên hệ, mỗi câu phải phân biệt một tình huống, một giá trị biên hoặc một hệ quả khác có căn cứ. Không chỉ đổi cách nói hay đổi tên. Đối chiếu các câu trước khi in, giữ nguyên điều kiện và kiểm riêng từng khóa.",
      "Bỏ riêng từng bài cần thiết phải làm mất căn cứ cho cùng kết luận. Nếu chỉ ghép hai câu nhớ riêng, đổi cách đặt vấn đề ngay. Hai trích dẫn không chứng minh liên bài.",
      ...(role==="Q05"?["Đặt ca lâm sàng. Thay đúng một dữ kiện ca quyết định phải đổi ít nhất một đáp án đúng. Đổi chi tiết vô can phải giữ khóa. Không hỏi thuộc lòng chẩn đoán đã nêu."]:[])
    ]:[]),
    "Kiểm riêng cả bốn lựa chọn trước khi in. Mỗi lựa chọn phải có text, correct kiểu boolean, rationale và sources. Viết riêng một lý do ngắn nêu dữ kiện nào làm lựa chọn đúng hoặc sai, kể cả nhiễu, dẫn mã P thật trong sources của chính lựa chọn. Thiếu trường, chỉ khoảng trắng, nhắc lại lựa chọn hoặc chỉ ghi đúng/sai đều thiếu lý do. Sửa trong lượt này. explanation chung không thay rationale.",
    "Không viện chữ cái, vị trí, ID hay mã nguồn trong lời văn. Kiểm từng ID. Chỉ trả JSON theo mẫu sau, đủ bốn object trong options của mỗi item.",
    JSON.stringify({items:[{id:"…",stem:"…?",complexity:"…",options:Array.from({length:4},(_,i)=>({
      text:"…",correct:i%2===0,rationale:"…",sources:["P…"]
    })),explanation:"…"}]})
  ];
}
