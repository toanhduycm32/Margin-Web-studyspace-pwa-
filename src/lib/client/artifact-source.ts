import { createElement } from "react";

export function canNavigateArtifactSource(artifactSourceMd5: string, currentSourceMd5: string | undefined): boolean {
  return /^[a-f0-9]{32}$/i.test(artifactSourceMd5) &&
    artifactSourceMd5.toLowerCase() === currentSourceMd5?.toLowerCase();
}

export function artifactSourceNavigation(saved: string | undefined, current: string | undefined,
  pageCount: number | undefined, jump: (page: number) => void) {
  const matches = !!saved && canNavigateArtifactSource(saved, current);
  const openSourcePage = matches && pageCount ? (page: number) => {
    if (Number.isInteger(page) && page >= 1 && page <= pageCount) jump(page);
  } : undefined;
  return { matches, openSourcePage };
}

// Both the Quiz header and the saved excerpt keep their historical page label.
export function ArtifactPageLabel({ startPage, endPage, header, onOpenPage }: {
  startPage: number; endPage: number; header?: boolean; onOpenPage?: (page: number) => void;
}) {
  const label = `${header ? "TRANG" : "Trang"} ${startPage}${endPage === startPage ? "" : `–${endPage}`}`;
  return onOpenPage ? createElement("button", { type: "button", className: "text-link", onClick: () => onOpenPage(startPage) },
    `${label} ↗`) : createElement("span", { className: "quiet" }, label);
}
