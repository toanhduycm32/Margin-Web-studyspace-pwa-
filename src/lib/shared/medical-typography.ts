// Conservative repairs for confirmed extraction/model slips. Never infer or
// change a diagnosis, drug, measurement, or clinical condition here.
export function polishMedicalTypography(value: string): string {
  const matchCase = (match: string, replacement: string) =>
    /^\p{Lu}/u.test(match) ? replacement[0].toLocaleUpperCase("vi") + replacement.slice(1) : replacement;
  return value.normalize("NFC")
    .replace(/(?<![\p{L}])giải phẩu(?![\p{L}])/giu, (match) => matchCase(match, "giải phẫu"))
    .replace(/(?<![\p{L}])nhận địch(?![\p{L}])/giu, (match) => matchCase(match, "nhận định"))
    .replace(/(?<![\p{L}])thai kỹ(?![\p{L}])/giu, (match) => matchCase(match, "thai kỳ"))
    .replace(/(?<![\p{L}])rạng miệng(?![\p{L}])/giu, (match) => matchCase(match, "răng miệng"))
    .replace(/(?<![\p{L}])trillion bít(?![\p{L}])/giu, (match) => matchCase(match, "trám bít"))
    .replace(/(?<![\p{L}])trăm vĩnh viễn(?![\p{L}])/giu, (match) => matchCase(match, "trám vĩnh viễn"))
    .replace(/(?<![\p{L}])dữ liện(?![\p{L}])/giu, (match) => matchCase(match, "dữ liệu"))
    .replace(/(?<![\p{L}])đặc điển(?![\p{L}])/giu, (match) => matchCase(match, "đặc điểm"))
    .replace(/(\d)\s*[oº]\s*C(?![\p{L}])/giu, "$1 °C");
}
