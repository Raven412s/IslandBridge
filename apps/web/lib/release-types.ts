export interface ReleaseArtifact {
  id: string;
  label: string;
  platform: 'windows' | 'android';
  fileName: string;
  url: string;
  bytes: number;
  sizeLabel: string;
  sha256: string;
  updatedAt: string;
}

export interface ReleaseManifest {
  version: string;
  generatedAt: string;
  artifacts: ReleaseArtifact[];
}
