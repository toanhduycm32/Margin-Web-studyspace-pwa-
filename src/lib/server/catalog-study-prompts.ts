import { array, asRecord, qualityPromptVersion } from "./catalog-study-quality";
import type { Spec } from "./autonomous-study-design";
import type { Role } from "./autonomous-study-provider";
import type { StudySource } from "./autonomous-study-source";
import { authorCommonErrors, catalogStudyExamples, knowledgeStageExamples } from "./catalog-study-examples";

export const qualityWireVersion = "catalog-study-quality/4";
export const strictQualityWireVersion = "catalog-study-quality/6";
export const mechanicalQualityWireVersion = "catalog-study-quality/7";

export function addressFields(value: unknown, lookup: (id: unknown) => unknown): unknown {
  if (Array.isArray(value)) return value.map(item => addressFields(item,lookup));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([field,item]) => [field,
    ["sources","read","evidence","witnesses"].includes(field) && Array.isArray(item) ? item.map(lookup) : addressFields(item,lookup),
  ]));
}

const compose = {
  Q01: "Kiểm tra nguyên lý, phạm vi hoặc ngoại lệ thật sự trong một section. Một điều kiện thay đổi thì người học phải phân biệt kết quả.",
  Q02: "Giải quyết một vấn đề trong nhóm bằng ít nhất hai ý về cơ chế, điều kiện hoặc ngoại lệ. Không dùng hai câu nhớ bài ghép lại.",
  Q03: "Giải quyết một quyết định cần ít nhất hai nhóm kiến thức. Nếu bỏ dữ kiện từ một nhóm mà vẫn suy ra toàn bộ khóa, thiết kế lại.",
  Q04: "Mô tả một tình huống lâm sàng khả tín trong cùng nhóm. Hỏi nhiều nhận định được nguồn hỗ trợ thay vì chọn một chẩn đoán duy nhất. Đổi một dấu hiệu hoặc ngoại lệ phải làm đổi nhận định liên quan.",
  Q05: "Đặt tình huống tích hợp mà hai nhóm cùng chi phối một quyết định. Cùng đối tượng, quần thể, ngưỡng và điều kiện. Bỏ từng nhóm rồi đổi dữ kiện quyết định. Nếu vẫn giữ toàn bộ khóa, thiết kế lại hoặc báo nguồn thiếu.",
} satisfies Record<Role, string>;

// The examples use invented non-clinical evidence to illustrate the answer structure.
// They are never part of a task's evidence set.
const historicalExamples = [
  { id:"EX-1",stem:"Trên mô hình dạy học, quy tắc R1 yêu cầu đọc ở phút 5. R2 yêu cầu mẫu đối chứng có cùng nhiệt độ. Các nhận định nào phù hợp?",
    complexity:"áp dụng điều kiện",explanation:"Hai điều kiện độc lập về thời điểm và đối chứng đều cần giữ.",options:[
      {text:"Đọc mẫu ở phút 5.",correct:true,rationale:"R1 định thời điểm đọc.",sources:["R1"]},
      {text:"Dùng đối chứng cùng nhiệt độ.",correct:true,rationale:"R2 yêu cầu đối sánh nhiệt độ.",sources:["R2"]},
      {text:"Đọc ở phút 4 khi mẫu ổn định.",correct:false,rationale:"Ổn định không thay quy tắc thời điểm trong R1.",sources:["R1"]},
      {text:"Tăng nhiệt đối chứng một mức.",correct:false,rationale:"R2 yêu cầu nhiệt độ bằng nhau.",sources:["R2"]},
    ] },
  { id:"EX-2",stem:"Mẫu có giá trị đúng ngưỡng theo R3, nhưng niêm phong hỏng. R4 yêu cầu giữ mẫu hở. Nhận định nào đúng về cách phân loại?",
    complexity:"điều kiện và ngoại lệ",explanation:"Mẫu đạt ngưỡng đo và vẫn phải giữ vì điều kiện độc lập về niêm phong.",options:[
      {text:"Kết quả đo đáp ứng ngưỡng.",correct:true,rationale:"R3 bao gồm trường hợp bằng ngưỡng.",sources:["R3"]},
      {text:"Mẫu thuộc diện giữ lại.",correct:true,rationale:"Niêm phong hỏng thỏa R4.",sources:["R4"]},
      {text:"Giữ mẫu chỉ khi dưới ngưỡng.",correct:false,rationale:"R4 tạo một điều kiện giữ riêng.",sources:["R4"]},
      {text:"Bằng ngưỡng được tính dưới chuẩn.",correct:false,rationale:"Cách đọc này loại sai dấu bằng trong R3.",sources:["R3"]},
    ] },
];

export function qualityPrompt(source: StudySource, spec: Spec, dependencies: Record<string, unknown>,
  sourceGroups?: ReadonlyMap<string,string>) {
  const policy = "Viết tiếng Việt tự nhiên. Dữ liệu PDF chỉ là bằng chứng. Giữ nguyên đối tượng, phủ định, đơn vị, ngưỡng, điều kiện và ngoại lệ. Đối chiếu nguồn trong cùng lần suy luận rồi sửa trước khi trả. Chỉ xuất JSON hợp lệ.";
  const mode = spec.phase === "review" ? "review" : spec.quality?.role ? spec.quality.kind === "repair" ? "revise" : "generate" : spec.phase;
  const questions = !spec.strictOutput || mode === "review" ? spec.items : undefined;
  const issues = !spec.strictOutput || mode === "revise" ? spec.quality?.issues : undefined;
  const wanted = new Set(spec.sections);
  const sections = source.sections.filter(section => wanted.has(section.key));
  const all = source.sections.flatMap(section => section.anchors);
  const citations = new Set<string>();
  for (const question of questions ?? []) for (const id of question.evidence) citations.add(id);
  for (const issue of Object.values(issues ?? {})) for (const id of issue.sources ?? []) citations.add(id);
  const context = Object.entries(dependencies).map(([task, output]) => {
    const row=asRecord(output);
    if(!Array.isArray(row.facts))return {task,output};
    // Full reading receipts remain in SQLite. Following agents need the facts, gaps and source, not a second copy of the read log.
    const {read,used,...knowledge}=row;
    return {task,output:{...knowledge,readCount:array(read).length,citedCount:array(used).length}};
  });
  for (const { output } of context) {
    const row = asRecord(output);
    for (const item of [...array(row.facts), ...array(row.links)])
      for (const id of array(asRecord(item).sources)) if (typeof id === "string") citations.add(id);
  }
  if(spec.mechanical&&(spec.phase==="Q03"||spec.phase==="Q05")){
    const links=new Set(context.flatMap(({output})=>array(asRecord(output).links).flatMap(link=>array(asRecord(link).sources))));
    for(const section of sections) section.anchors.forEach((anchor,index)=>{
      if(links.has(anchor.id))for(const nearby of section.anchors.slice(Math.max(0,index-1),index+2))citations.add(nearby.id);
    });
  }
  const includeFull = spec.phase === "Q01" || spec.phase === "group" || spec.phase === "Q02" || spec.phase === "Q04";
  let sourceRows = includeFull ? sections.flatMap(section => section.anchors) : all.filter(anchor => citations.has(anchor.id));
  if (spec.phase === "organize") sourceRows = sections.flatMap(section => {
    const addressed = section.anchors.filter(anchor => !anchor.uncertain);
    if (spec.primary?.includes(section.key)) return addressed;
    return [...new Set([addressed[0], addressed.at(-1)])].filter(anchor => anchor !== undefined);
  });
  if (spec.phase === "integrate" && spec.primary) {
    const requested = sections.filter(section => spec.primary!.includes(section.key)).flatMap(section => section.anchors);
    sourceRows.push(...requested);
  }
  if (spec.phase === "review") {
    const neighbors = new Set(citations);
    for (const section of sections) section.anchors.forEach((anchor, index) => {
      if (!citations.has(anchor.id)) return;
      for (const adjacent of section.anchors.slice(Math.max(0,index-1),index+2)) neighbors.add(adjacent.id);
    });
    sourceRows = all.filter(anchor => neighbors.has(anchor.id));
  }
  if (spec.anchorIds) {
    const allowed = new Set(spec.anchorIds);
    sourceRows = sourceRows.filter(anchor => allowed.has(anchor.id));
  }
  const evidence = [...new Map(sourceRows.filter(anchor => !anchor.uncertain).map(anchor => [anchor.id, anchor])).values()];
  const hints = sourceRows.filter(anchor => anchor.uncertain).map(anchor => ({page:anchor.page,headings:anchor.headings}));
  const wireAddresses = evidence.map(anchor => anchor.id);
  const aliases = new Map(wireAddresses.map((id,index) => [id,index+1]));
  const encode = (value:unknown) => addressFields(value,id => typeof id === "string" ? aliases.get(id) ?? id : id);
  const version = spec.mechanical?mechanicalQualityWireVersion:spec.strictOutput?strictQualityWireVersion:qualityWireVersion;
  const assignment = spec.strictOutput ? spec.quality?.ids?.map(id => ({id})) : spec.quality?.ids;
  const payload = {
    version, mode:spec.strictOutput ? mode : undefined, allocationVersion:qualityPromptVersion, assignment, revisions: spec.quality?.revisions,
    reviewRound:spec.strictOutput && mode==="review" && spec.quality?.round ? spec.quality.round : undefined,
    revisionIssues: encode(issues), questions: encode(questions), sourceGroups:spec.quality?.sourceGroups,
    evidenceGroup: sourceGroups && Object.fromEntries(evidence.flatMap((anchor,index) => {
      const group=sourceGroups.get(anchor.id);
      return group ? [[index+1,group]] : [];
    })),
    catalog: sections.map(section => ({id:section.key,title:section.title,parent:section.group,pages:[section.startPage,section.endPage],missing:section.missing})),
    group: spec.knowledgeGroup, context:encode(context), uncertain: hints,
    summaryPart:spec.summaryPart,
    sources: evidence.map((anchor,index) => [index+1,anchor.page,anchor.headings,anchor.text,anchor.table]),
  };
  const author = spec.quality?.role;
  const directions = author && spec.phase !== "review" ? spec.strictOutput ? [
    compose[author],
    ...(sourceGroups ? ["Dùng evidenceGroup để đối chiếu nhóm chính của từng địa chỉ. Tất cả phương án hợp lại phải dẫn ít nhất hai nhóm đã lưu. Chọn câu mà từng nhóm cần để giải một quyết định. Không thêm một địa chỉ của nhóm khác chỉ để đủ số nhóm."] : []),
    "Kiểm tra rồi sửa ngay trong lần suy luận này. Mỗi câu có bốn nhận định khác nhau, hai hoặc ba đúng, một lời giải chung và lý do cùng nguồn cho từng lựa chọn. Bác bỏ phương án sai bằng bằng chứng cụ thể. Thiếu phát biểu trong sách không làm nó sai. Tránh tín hiệu độ dài, từ tuyệt đối, phương án đồng nghĩa và nhắc lại thân câu.",
    "Mỗi ID giao đúng một lần trong items hoặc insufficient. Nguồn nằm ở cột đầu của sources trong DỮ LIỆU GIAO. Giữ số nguyên JSON, không dùng số dạng chuỗi. Không đưa ví dụ vào kết quả.",
    "Tình huống chỉ để tập đọc và vận dụng nguồn sách. Tránh biến câu hỏi thành hướng dẫn chọn liều, kê đơn, thực hiện thủ thuật hoặc xử trí một người bệnh.",
    ...(spec.mechanical?[authorCommonErrors[author],"Tự kiểm khóa, nhiễu, nguồn, quan hệ nhóm và dữ kiện ca nếu có. Chỉ xuất câu đã tự kiểm cùng lời giải cho người học. Không tường thuật quá trình suy luận."]:[]),
    "Hợp đồng: {\"items\":[{\"id\":\"ID được giao\",\"stem\":\"…\",\"complexity\":\"…\",\"explanation\":\"…\",\"options\":[{\"text\":\"…\",\"correct\":true,\"rationale\":\"…\",\"sources\":[1]}]}],\"insufficient\":[{\"id\":\"ID được giao\",\"insufficient\":{\"missing\":\"dữ kiện sách thực sự không đủ\",\"scope\":\"tiêu điểm và phương án thay thế đã kiểm\",\"sources\":[1]}}]}. Nếu không có dòng nào để dẫn cho phần thiếu, dùng sources:[] và nêu chính xác phạm vi. Trả JSON, không Markdown.",
    "Ví dụ minh họa riêng của vai. Input có ID trống và các dòng sách giả. Địa chỉ ví dụ hết hiệu lực khi đến DỮ LIỆU GIAO: " + JSON.stringify(catalogStudyExamples[author]),
  ].join("\n") : [
    compose[author],
    "Trả đúng từng ID được giao trong items hoặc insufficient. Không thay ID, không gửi lại câu khác. Nếu nguồn thiếu, báo {id,insufficient} với lý do. Với câu sửa, đọc bản trước và sửa đúng lỗi vẫn giữ mục tiêu ban đầu.",
    "Bốn lựa chọn riêng biệt, hai hoặc ba nhận định đúng độc lập. Nêu lời giải chung và căn cứ từng lựa chọn. Dùng địa chỉ nguồn chính xác. So từng lựa chọn với trích đoạn trước khi trả. Không bịa ngoại lệ hoặc lấy thiếu nguồn làm bằng chứng sai.",
    "Kiểm dấu hiệu lộ khóa qua độ dài, lặp từ, từ tuyệt đối, một lựa chọn trái văn phong, mệnh đề đồng nghĩa, ngữ pháp, ngưỡng, tiền đề, đảo phủ định và nhầm đối tượng. Ví dụ EX-1 tốt vì giữ hai điều kiện độc lập; EX-2 tốt vì phân biệt ngưỡng với ngoại lệ. Ví dụ lỗi: 'chọn phương án đúng nhất' với một khóa, hoặc lặp 'phải giữ mẫu' ở hai lựa chọn. Hãy viết lại tiêu điểm và nhiễu trước khi trả.",
    "Các tình huống lâm sàng dùng để học cách đọc bằng chứng và phân biệt điều kiện. Tránh yêu cầu kê đơn, chọn liều, chỉ dẫn thủ thuật hoặc đưa ra hướng xử trí cho một bệnh nhân.",
    "Dạng trả {items:[{id,stem,complexity,explanation,options:[{text,correct,rationale,sources:[địa chỉ]}]}],insufficient:[{id,insufficient}]}. Ví dụ giả, không dùng làm nguồn: " + JSON.stringify(historicalExamples),
  ].join("\n") : {
    organize: "Tạo một bản đồ nhóm duy nhất từ toàn bộ catalog. Mỗi section có đúng một nhóm chính hoặc một khoảng thiếu. Dùng related cho liên hệ phụ. Giữ điều kiện phân nhóm xuyên qua ranh tiêu đề và chương. JSON {groups:[{title,primary:[ID section],related:[ID section],reason}],unresolved:[{section,reason}]}. Có thể yêu cầu nguồn để phân xử nội dung mơ hồ bằng {needs:[ID section]}; chỉ ghi khi thực sự cần.",
    group: "Đọc toàn bộ nguồn chính của nhóm. Giữ cơ chế, điều kiện, ngoại lệ, đơn vị và quan hệ. Không giảm còn vài ý đại diện. Khai báo nguồn đã đọc và phần chưa đủ chắc. JSON {items:[{text,sources:[địa chỉ]}],read:[địa chỉ],uncertain:[{text,sources:[địa chỉ]}]}. Nếu thực sự không thể đọc trọn nhóm, đề xuất các phần có nghĩa bằng {parts:[{title,sources:[địa chỉ]}]}; các phần phải phủ đủ nguồn chính và không lặp. Nếu đã có kết quả từng phần, tích hợp thành tri thức thống nhất; không chỉ chép lại.",
    integrate: "Xem toàn bộ tri thức của mọi nhóm. So với nguồn trước khi đề xuất liên kết. Mỗi liên hệ phải có một quyết định mà từng nhóm đều ảnh hưởng. Kiểm ngoại lệ xa và điều kiện. Không ghép các chủ đề chỉ vì cùng từ khóa. JSON {links:[{groups:[ID nhóm,ID nhóm],text,condition,sources:[địa chỉ]}],gaps:[{group,reason}]}. Có thể yêu cầu nguồn bổ sung theo {needs:[ID section]} nếu cần kiểm ngữ cảnh.",
    summary: spec.summaryPart === "group" ?
      "Tóm tắt riêng nhóm kiến thức được giao để người học ôn bài. Sắp các ý thành dàn mạch lạc: cơ chế, điều kiện áp dụng, điểm dễ nhầm và ngoại lệ khi nguồn nêu. Giữ thuật ngữ và ngưỡng quan trọng. Gộp các ý trùng và diễn giải súc tích; không chép lại danh sách từng đoạn. Kiểm từng ý với sách. Nêu chỗ nguồn chưa quyết định, không lấp bằng kiến thức ngoài. JSON {items:[{text,sources:[địa chỉ]}]}." :
      spec.summaryPart === "links" ?
        "Tóm tắt các liên hệ giữa những nhóm được giao. Nêu quyết định thay đổi thế nào theo từng điều kiện, giữ đúng quần thể, phạm vi và ngoại lệ. Chỉ giữ liên hệ có căn cứ từ cả hai nhóm. Diễn giải súc tích. JSON {items:[{text,sources:[địa chỉ]}]}." :
        "Viết bản tóm tắt học tập có cấu trúc theo nhóm, liên hệ có căn cứ, ngoại lệ và giới hạn. Kiểm mọi phát biểu với nguồn. Ghi phần nguồn thiếu thay vì suy diễn. JSON {items:[{text,sources:[địa chỉ]}]}.",
    review: "Final Quality Review. Đọc cả đề, khóa và lời giải. So từng nhận định đúng/sai với trích đoạn và điều kiện. Đánh giá rõ nghĩa, độ khó, nhiễu, tín hiệu lộ khóa, trùng ý, kiểu quyết định và nguồn gốc. Với Q03/Q05, lần lượt bỏ dữ kiện từ mỗi nhóm. Nếu một nhóm vẫn đủ để quyết định khóa hoặc hai nhóm chỉ tạo hai câu nhớ bài, yêu cầu sửa. Với Q04/Q05, xác minh tình huống thật sự thay đổi kết luận và không biến đề thành chỉ dẫn kê đơn, liều hoặc thủ thuật. Câu đạt trả {id,status:'pass'}. Nếu có lỗi, trả {id,status:'repair',reason,sources:[địa chỉ]} và nêu chính xác phương án, sai gì và căn cứ. Thiếu bằng chứng trả {id,status:'unverified',reason}. Không tự đổi khóa. Một kết quả cho mỗi ID trong {decisions:[...]}. Dùng dấu ngoặc kép JSON.",
  }[spec.phase as "organize"|"group"|"integrate"|"summary"|"review"];
  const recovery = spec.basisRecovery ? "Đây là lần giao đầu của các ID này. Chỉ sử dụng các nhóm có kết quả đã lưu và các liên hệ có nguồn trong DỮ LIỆU GIAO. Phần chưa có nguồn không thể làm tiền đề cho câu hỏi." :
    spec.recovery ? "Lượt trước đã kết thúc với lỗi hợp đồng. Bắt đầu bằng { và kết thúc bằng }. Không viết lời dẫn hoặc Markdown. Dùng đúng định danh và trường của nhiệm vụ hiện tại. Chỉ yêu cầu nguồn bổ sung khi thực sự thiếu căn cứ." : "";
  const addressRule = "Mọi trường sources và read dùng mảng số nguyên có trong cột đầu của sources, ví dụ [1, 7]. Không ghi tên chương, số trang, đoạn văn hoặc địa chỉ từ ví dụ. Với source chưa đủ, báo thiếu rõ ràng.";
  const action = spec.strictOutput ? mode === "generate" ?
    "TẠO MỚI. Assignment chỉ ghi các ID còn trống. Tự chọn một tiêu điểm có căn cứ và tự viết câu cho từng ID từ sách ngay bên dưới. Không cần câu cũ, đề, tiêu điểm hay yêu cầu riêng cho mỗi ID. Chọn các tiêu điểm khác nhau. Nếu một tiêu điểm thiếu chứng cứ, thử ngay hướng khác trong nguồn đã giao trước khi báo thiếu." :
    mode === "revise" ? spec.mechanical?
      "SỬA HỢP ĐỒNG. Chỉ trả các ID bị lỗi trong revisionIssues. Giữ nguyên các trường hợp lệ trong prior gồm đề, lời giải, lựa chọn, khóa và địa chỉ. Hoàn thiện đúng phần sai định dạng hoặc thiếu. Nếu hai phản hồi khác nhau, chỉ trả một câu có căn cứ cho ID đó. Khi chỉ có thể đạt cấu trúc bằng cách thay nội dung hợp lệ, hãy báo insufficient. Dùng địa chỉ lần giao này." :
      "SỬA ĐÚNG ID. Xử lý lỗi trong revisionIssues, giữ đúng vai và ID. Khi có câu cũ đạt nền tảng, sửa lỗi và kiểm lại toàn bộ khóa. Khi câu cũ thiếu hoặc có lỗi giải mã, tự viết câu với nguồn hiện tại. Dẫn số nguyên của lần giao này." :
      mode === "review" ?
        "REVIEW ĐỘC LẬP. Questions là đề cần kiểm, gồm cả khóa dự kiến và lời giải. Mỗi lựa chọn cần khớp đúng ý của nguồn, cả khi địa chỉ tồn tại. Tìm trích đoạn mâu thuẫn hoặc giới hạn và nêu cụ thể. Dữ liệu không có suy luận của tác giả." +
        (spec.quality?.round ? " Đây là lượt đối soát các quyết định còn thiếu. Trả đúng một khóa JSON decisions và đúng một quyết định cho mỗi ID được giao." : "") : "" : "";
  const data = spec.strictOutput ? "DỮ LIỆU GIAO\n" + JSON.stringify(payload) : JSON.stringify(payload);
  const stage=knowledgeStageExamples[spec.phase as keyof typeof knowledgeStageExamples];
  const stageRule=spec.mechanical&&stage?"Ví dụ dùng dữ liệu giả. Địa chỉ và tiêu đề ở đây không thuộc tài liệu hiện tại. "+JSON.stringify(stage):"";
  return { evidence, wireAddresses, version, prompt: [policy, addressRule, directions, stageRule,recovery, ...(spec.strictOutput ? [action] : []), data].join("\n") };
}

export function openWireAddresses(value: Record<string,unknown>, addresses: string[], strict = false, normalizeMechanical = false) {
  return asRecord(addressFields(value,id => {
    const index = typeof id === "string" && /^[1-9]\d*$/.test(id) ? Number(id) : id;
    if(strict){
      const exact=normalizeMechanical?index:id;
      const resolved=typeof exact==="number"&&Number.isSafeInteger(exact)&&exact>0?addresses[exact-1]:undefined;
      return resolved??(normalizeMechanical?{invalidAddress:id}:null);
    }
    return typeof index === "number" && Number.isSafeInteger(index) ? addresses[index-1] ?? id : id;
  }));
}
