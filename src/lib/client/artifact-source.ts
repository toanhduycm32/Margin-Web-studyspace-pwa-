export function canNavigateArtifactSource(artifactSourceMd5: string, currentSourceMd5: string | undefined): boolean {
  return /^[a-f0-9]{32}$/i.test(artifactSourceMd5) &&
    artifactSourceMd5.toLowerCase() === currentSourceMd5?.toLowerCase();
}
