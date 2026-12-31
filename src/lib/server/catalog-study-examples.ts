import type { Role } from "./autonomous-study-provider";

type Choice = [text: string, correct: boolean, rationale: string, sources: number[]];

function example(role: Role, lesson: [address: number, group: string, fact: string][],
  stem: string, complexity: string, explanation: string, choices: Choice[],
  nearMiss: { change: string; verdict: string; correction: string }) {
  const id = "EX-" + role;
  const output = {id,stem,complexity,explanation,
    options:choices.map(([text,correct,rationale,sources]) => ({text,correct,rationale,sources}))};
  return {input:{assignment:[{id}],lesson},output,nearMiss};
}

// Invented teaching scenarios. Addresses exist only inside each example.
export const catalogStudyExamples = {
  Q01: example("Q01", [
    [1,"Mẫu","Chiều cao của bể giữ nguyên khi lượng nước nạp bằng lượng thoát."],
    [2,"Mẫu","Trong lịch thử, lưu lượng đạt đỉnh buổi sáng và đáy buổi tối."],
    [3,"Mẫu","Thử nghiệm chưa xác định tuổi của bơm liên quan thế nào đến lưu lượng."],
  ],"Nhận định nào đúng về sự ổn định và dòng nước trong lần thử?",
  "Phân biệt cân bằng động, chiều thay đổi và mức chắc chắn.",
  "Chiều cao ổn định có thể đi cùng dòng vào và ra. Lịch thử cho biết thời điểm cực trị và để mở tác động của tuổi bơm.",[
    ["Chiều cao ổn định tương thích với dòng vào và ra.",true,"Hai dòng có thể cùng tồn tại và cân bằng.",[1]],
    ["Lưu lượng xuống mức thấp nhất buổi sáng.",false,"Buổi sáng là thời điểm cực đại.",[2]],
    ["Ảnh hưởng của tuổi bơm vẫn chưa được xác định.",true,"Thử nghiệm để ngỏ mối liên hệ này.",[3]],
    ["Muốn giữ chiều cao, dòng vào phải vượt dòng ra.",false,"Điều kiện được nêu là hai lượng bằng nhau.",[1]],
  ],{change:"Báo thiếu vì không được giao sẵn đề, hoặc khẳng định tuổi bơm không ảnh hưởng.",
    verdict:"ID chỉ là chỗ trống. Chưa xác định khác với không có ảnh hưởng.",
    correction:"Tự đặt câu từ cân bằng và giữ nguyên mức chắc chắn ở lựa chọn thứ ba."}),
  Q02: example("Q02",[
    [1,"Điểm nhóm","Điểm gộp là tổng lần đạt chia tổng lần thử hợp lệ."],
    [2,"Điểm nhóm","Loại lần bị hủy khỏi cả tử và mẫu."],
  ],"A đạt 8/10 lượt hợp lệ. B đạt 9/30 lượt hợp lệ, ngoài ra có hai lượt hủy. Nhận định nào đúng?",
  "Vận dụng hai quy tắc trong cùng nhóm.",
  "Có 17 lần đạt trên 40 lượt hợp lệ. B cung cấp 30 trong 40 lượt hợp lệ.",[
    ["Điểm gộp bằng 55%.",false,"55% là trung bình không trọng số của hai tỷ lệ.",[1]],
    ["B đóng góp 75% số lượt hợp lệ.",true,"B cung cấp 30 trên 40 lượt sau khi lọc.",[1,2]],
    ["Điểm gộp sau khi lọc bằng 42,5%.",true,"Lấy 17 chia 40.",[1,2]],
    ["Hai lượt hủy tăng mẫu số lên 42.",false,"Lượt hủy không tham gia tử hoặc mẫu.",[2]],
  ],{change:"Chỉ hỏi tên công thức tính điểm.",verdict:"Không áp dụng điều kiện loại trừ.",
    correction:"Cho dữ kiện về lượt hủy và số lượt hợp lệ khác nhau giữa hai phần."}),
  Q03: example("Q03",[
    [1,"Hiệu chỉnh","Giá trị hiệu chỉnh bằng số đọc trừ độ lệch."],
    [2,"Phân loại","Giá trị hiệu chỉnh từ 50 trở lên thuộc P, dưới 50 thuộc Q."],
  ],"Thiết bị đọc 52 với độ lệch +3. Thay đổi nào chuyển kết quả từ Q sang P nếu giữ nguyên đại lượng còn lại?",
  "Một kết quả phụ thuộc cả phép hiệu chỉnh lẫn ngưỡng.",
  "Giá trị ban đầu là 49. Chỉ những thay đổi đưa giá trị lên ít nhất 50 mới đổi phân loại.",[
    ["Tăng số đọc lên 53.",true,"53 trừ 3 đạt ngưỡng 50.",[1,2]],
    ["Tăng độ lệch lên +4.",false,"52 trừ 4 cho 48.",[1,2]],
    ["Giảm số đọc xuống 51.",false,"51 trừ 3 cho 48.",[1,2]],
    ["Giảm độ lệch xuống +2.",true,"52 trừ 2 đạt ngưỡng 50.",[1,2]],
  ],{change:"Hỏi cách hiệu chỉnh và tên loại P ở hai lựa chọn độc lập.",
    verdict:"Hai mẩu ghi nhớ không cùng quyết định một kết quả.",
    correction:"Bắt buộc hiệu chỉnh trước khi phân loại từng phương án."}),
  Q04: example("Q04",[
    [1,"Ghi nhận","Một vị trí được ghi dương, âm hoặc chưa đánh giá."],
    [2,"Ghi nhận","Tỷ lệ dương tính trên số vị trí đã đánh giá."],
  ],"Phiếu nghiên cứu giả định ghi hai vị trí dương, ba âm, một chưa đánh giá. Khám bổ sung vị trí còn lại cho kết quả âm. Nhận định nào đúng?",
  "Kết quả khám bổ sung tác động lên phép tính.",
  "Tỷ lệ đổi từ 2/5 sang 2/6. Kết quả bổ sung âm làm mẫu số tăng và tử số giữ nguyên.",[
    ["Tỷ lệ ban đầu tính trên sáu vị trí.",false,"Ban đầu chỉ năm vị trí đã được đánh giá.",[1,2]],
    ["Tỷ lệ dương lần đầu bằng 40%.",true,"Hai trên năm vị trí đã đánh giá.",[2]],
    ["Sau lượt bổ sung, tử số vẫn bằng hai.",true,"Vị trí bổ sung được ghi âm.",[1]],
    ["Tỷ lệ dương cuối bằng một phần ba.",true,"Hai trên sáu vị trí đã đánh giá.",[1,2]],
  ],{change:"Coi vị trí chưa đánh giá là âm ngay lần đầu.",
    verdict:"Sai trạng thái. Nếu kết quả bổ sung là dương thì tử số và tỷ lệ cuối đổi.",
    correction:"Giữ ba trạng thái riêng và chỉ đổi trạng thái khi dữ kiện phiếu cho phép."}),
  Q05: example("Q05",[
    [1,"Ghép cặp","Ghép hai lần khám khi cùng vị trí và cả hai đều được đánh giá."],
    [2,"Cải thiện","Cặp hợp lệ cải thiện khi điểm lần sau giảm từ hai đơn vị trở lên."],
  ],"Phiếu giả định ghi A 5→3, B 4→3, C 6→chưa đánh giá, D 5→2. Giá trị 2 ở dòng D thuộc vị trí khác. Nhận định nào đúng?",
  "Ghép cặp và xác định kết quả trong cùng quyết định.",
  "Chỉ A và B là cặp hợp lệ. Chỉ A đạt mức giảm yêu cầu. Đổi vị trí của số 2 có thể đổi cả kết quả D và tỷ lệ.",
  [
    ["A được tính là cải thiện.",true,"Ghép được và điểm giảm đúng hai.",[1,2]],
    ["B được tính là cải thiện.",false,"Ghép được nhưng chỉ giảm một.",[1,2]],
    ["Một nửa số cặp hợp lệ cải thiện.",true,"Chỉ A đạt trong hai cặp hợp lệ.",[1,2]],
    ["D được tính là cải thiện.",false,"Hai lần ghi không thuộc cùng vị trí.",[1]],
  ],{change:"Ra khóa dựa riêng vào chênh lệch điểm và đánh dấu D đúng.",
    verdict:"Quy tắc ghép cặp có tác dụng quyết định. Nếu số 2 thuộc D thì D đổi trạng thái và tỷ lệ thành 2/3.",
    correction:"Xác minh cặp hợp lệ trước khi xét ngưỡng giảm."}),
} satisfies Record<Role, ReturnType<typeof example>>;

export const authorCommonErrors:Record<Role,string>={
  Q01:"Chỉ có ID nghĩa là cần tự đặt câu. Tránh hai lựa chọn đảo cùng một phát biểu. Khi sách so hai điều kiện, ghi đối tượng và bên đối chứng.",
  Q02:"Bốn mục tra trực tiếp trong bảng chỉ đo trí nhớ. Chọn một quyết định gồm cơ chế và điều kiện trong nhóm. Thử đổi dữ kiện quyết định.",
  Q03:"Hai nhóm hỏi hai việc riêng thì chưa tích hợp. Thử bỏ từng nhóm. Nếu một nhóm đã giải đủ, chọn tiêu điểm khác. Dẫn đoạn chứa điều kiện, tránh dẫn riêng tiêu đề.",
  Q04:"Giữ đủ đơn vị, ngưỡng, đối tượng và nhánh ngoại lệ. Thử đổi đúng dữ kiện quyết định, không giả định kết quả ngoài ca.",
  Q05:"Không mượn nguồn khác quần thể hoặc lấy ca chỉ để trang trí. Gắn các nhóm vào cùng quyết định. Thử bỏ từng nhóm và thay dữ kiện.",
};

// Invented material for the knowledge stages. No content travels as book evidence.
export const knowledgeStageExamples={
  organize:{input:{sections:[["SA","Đọc và hiệu chỉnh"],["SB","Ngưỡng phân loại"],["SC","Đọc lại khi lệch"]]},
    output:{groups:[{title:"Phép đọc",primary:["SA","SC"],related:["SB"],reason:"Đọc lại thay đổi kết quả hiệu chỉnh."},
      {title:"Phân loại",primary:["SB"],related:["SA"],reason:"Ngưỡng áp lên giá trị đã hiệu chỉnh."}],unresolved:[]},
    error:"Ghi SC là primary hai lần do cùng từ với SB.",repair:"Giao SC cho nhóm đọc và chỉ liên hệ SB.",
    why:"Mỗi section có một nhóm đọc chính."},
  group:{input:{sources:[[1,"Hiệu chỉnh"],[2,"Giá trị hiệu chỉnh bằng số đọc trừ độ lệch dương."],[3,"Không áp dụng nếu lượt đo bị hủy."]]},
    output:{items:[{text:"Với lượt hợp lệ, trừ độ lệch dương khỏi số đọc. Lượt hủy nằm ngoài quy tắc.",sources:[2,3]}],read:[1,2,3],uncertain:[]},
    error:"Dẫn riêng [1], bỏ ngoại lệ và trả đồng thời parts.",repair:"Đọc tiếp [2,3], giữ ngoại lệ và chỉ trả facts khi đã đọc trọn.",
    why:"Hai đoạn liền nhau mới xác định phạm vi."},
  integrate:{input:{groups:["G1","G2"],sources:[[1,"Trừ độ lệch dương khỏi số đọc."],[2,"Loại P bắt đầu tại 50 trên số đã hiệu chỉnh."]]},
    output:{links:[{groups:["G1","G2"],text:"Phân loại theo số hiệu chỉnh.",condition:"Khi lượt hợp lệ, sửa số đọc rồi so với ngưỡng 50.",sources:[1,2]}],gaps:[]},
    error:"Gộp vì hai phần cùng có con số, rồi so ngưỡng với số thô.",repair:"Nối phép hiệu chỉnh với ngưỡng và giữ mốc biên.",
    why:"Cả hai nhóm chi phối một kết luận."},
  summary:{input:{sources:[[1,"Chỉ ghi các lượt hợp lệ."],[2,"Tỷ lệ dùng tổng lượt hợp lệ làm mẫu số."],[3,"Không nêu tỷ lệ cho lượt hủy."]]},
    output:{items:[{text:"Tính tỷ lệ trên các lượt hợp lệ. Tài liệu không mở rộng công thức cho lượt hủy.",sources:[1,2,3]}]},
    error:"Gộp lượt hủy vào mẫu số hoặc thêm công thức ngoài nguồn.",repair:"Giữ điều kiện đã nêu và gắn ba địa chỉ.",
    why:"Quy tắc và giới hạn đi cùng nhau."},
};
