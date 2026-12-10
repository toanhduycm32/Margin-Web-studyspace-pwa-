const matchCase = (match: string, replacement: string) =>
  /^\p{Lu}/u.test(match) ? replacement[0].toLocaleUpperCase("vi") + replacement.slice(1) : replacement;

export function repairVietnameseWordMixups(value: string): string {
  return value.normalize("NFC")
    .replace(/(?<![\p{L}])dinh nương(?![\p{L}])/giu, (match) => matchCase(match, "dinh dưỡng"))
    .replace(/(?<=(?:thử(?: nghiệm)?|viêm|mô|buồng|lộ|vế|về|cảm giác|tình trạng|bệnh lý)[ \t])tuxley(?![\p{L}])|(?<![\p{L}])tuxley(?=[ \t]+(?:chết|sống|răng|hoại tử)(?![\p{L}]))|(?<=cho thấy[ \t])tuxley(?=[ \t]+không đáp ứng)/giu,
      (match) => matchCase(match, "tủy"))
    .replace(/(?<=thử[ \t])tlymouth(?=[ \t]+(?:âm|dương)[ \t]+tính)/giu, (match) => matchCase(match, "tủy"))
    .replace(/(?<!\p{L})Sותר(?:[ \t]+với)?(?=[ \t]+(?:đoạn|trang|điều kiện)(?!\p{L}))/gu, "Trái với")
    .replace(/(?<![\p{L}])vô[ \t]+inorganic(?![\p{L}])/giu, (match) => matchCase(match, "vô cơ"))
    .replace(/(?<![\p{L}])hữu[ \t]+organic(?![\p{L}])/giu, (match) => matchCase(match, "hữu cơ"))
    .replace(/(?<![\p{L}])thám chám(?![\p{L}])/giu, (match) => matchCase(match, "thám châm"))
    .replace(/(?<![\p{L}])tai[ \t]+unfall(?![\p{L}])/giu, (match) => matchCase(match, "tai nạn"))
    .replace(/(?<!\p{L})taiungan(?=[ \t]+điều trị)/giu, (match) => matchCase(match, "tai nạn"))
    .replace(/(^|[.!?]\s+)(Ngreso)(?=[ \t]+(?:nêu|ghi|giải thích|định nghĩa|xác định|phân tách|xác nhận)(?![\p{L}]))/giu,
      (_match, before: string, word: string) => before + matchCase(word, "nguồn"));
}

// Conservative repairs for confirmed extraction/model slips. Never infer or
// change a diagnosis, drug, measurement, or clinical condition here.
export function polishMedicalTypography(value: string): string {
  return repairVietnameseWordMixups(value)
    .replace(/(?<!\p{L})myelinh(?!\p{L})/giu, (match) => matchCase(match, "myelin"))
    .replace(/(?<=loại[ \t])sifer(?!\p{L})/giu, (match) => matchCase(match, "sợi"))
    .replace(/(?<=thử[ \t])gộ(?=\s*[,.:;])/giu, (match) => matchCase(match, "gõ"))
    .replace(/(?<=khám[ \t])lâm sắc(?!\p{L})/giu, (match) => matchCase(match, "lâm sàng"))
    .replace(/(?<!\p{L})dồi dắp(?!\p{L})/giu, (match) => matchCase(match, "dồi dào"))
    .replace(/(?<=không khí[ \t])sot(?=[ \t]+dưới đáy)/giu, (match) => matchCase(match, "sót"))
    .replace(/(?<![\p{L}])giải phẩu(?![\p{L}])/giu, (match) => matchCase(match, "giải phẫu"))
    .replace(/(?<![\p{L}])nhận địch(?![\p{L}])/giu, (match) => matchCase(match, "nhận định"))
    .replace(/(?<![\p{L}])thai kỹ(?![\p{L}])/giu, (match) => matchCase(match, "thai kỳ"))
    .replace(/(?<![\p{L}])rạng miệng(?![\p{L}])/giu, (match) => matchCase(match, "răng miệng"))
    .replace(/(?<![\p{L}])trillion bít(?![\p{L}])/giu, (match) => matchCase(match, "trám bít"))
    .replace(/(?<![\p{L}])trăm vĩnh viễn(?![\p{L}])/giu, (match) => matchCase(match, "trám vĩnh viễn"))
    .replace(/(?<![\p{L}])dữ liện(?![\p{L}])/giu, (match) => matchCase(match, "dữ liệu"))
    .replace(/(?<![\p{L}])đặc điển(?![\p{L}])/giu, (match) => matchCase(match, "đặc điểm"))
    .replace(/(?<![\p{L}])viêm mô tể bào(?![\p{L}])/giu, (match) => matchCase(match, "viêm mô tế bào"))
    .replace(/(?<![\p{L}])phát triện(?![\p{L}])/giu, (match) => matchCase(match, "phát triển"))
    .replace(/(?<![\p{L}])kích thạch(?![\p{L}])/giu, (match) => matchCase(match, "kích thích"))
    .replace(/(?<![\p{L}])địịnh(?![\p{L}])/giu, (match) => matchCase(match, "định"))
    .replace(/(?<![\p{L}])hydroksi(?![\p{L}])/giu, (match) => matchCase(match, "hydroxy"))
    .replace(/(?<![\p{L}])aggreate(?![\p{L}])/giu, (match) => matchCase(match, "aggregate"))
    .replace(/(\d)\s*[oº]\s*C(?![\p{L}])/giu, "$1 °C");
}

// The provider occasionally emits an unrelated script or fuses a Vietnamese
// word with a long English fragment. These are transport/readability defects,
// not educational judgments. Source terms remain eligible when quoted as-is.
export function hasVisibleCorruption(value: string, source = ""): boolean {
  if (value.includes("\uFFFD")) return true;
  if (/[\p{L}][_{][\p{L}]/u.test(value) && !/[\p{L}][_{][\p{L}]/u.test(source)) return true;
  if (/(?<![\p{L}])tram(?![\p{L}])/iu.test(value) && /trám/iu.test(source)) return true;
  if (/NC cầu răng|cấn sâu/iu.test(value) && !/NC cầu răng|cấn sâu/iu.test(source)) return true;
  const unexpectedScript = value.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/gu) || [];
  if (unexpectedScript.some((character) => !source.includes(character))) return true;
  const fused = value.match(/[\p{L}]*[\u00c0-\u1eff][A-Za-z]{5,}[\p{L}]*/gu) || [];
  return fused.some((token) => !source.includes(token));
}
