import { getReleaseUrl } from '../config/releaseUrls';

export interface ReleaseInfo {
  required?: boolean;
  version: string;       // e.g. "1.0.0" (without 'v' prefix)
  tagName: string;       // e.g. "v1.0.0"
  name: string;          // Release title
  body: string;          // Release notes (markdown)
  htmlUrl: string;       // URL to the release page
  publishedAt: string;   // ISO date string
  assets: ReleaseAsset[];
}

export interface ReleaseAsset {
  name: string;
  browserDownloadUrl: string;
  size: number;
}

export interface UpdateCheckResult {
  hasUpdate: boolean;
  currentVersion: string;
  latestRelease: ReleaseInfo | null;
  error?: string;
  noRelease?: boolean;
}


type UpdateReply = Awaited<ReturnType<NonNullable<NetcattyBridge['checkForUpdate']>>>;

export function updateResult(currentVersion: string, reply?: UpdateReply): UpdateCheckResult {
  const empty = { hasUpdate: false, currentVersion, latestRelease: null };
  if (!reply || reply.error || reply.checking || reply.supported === false) {
    return { ...empty, error: reply?.error || 'Update service unavailable or busy' };
  }
  if (!reply.available) return empty;
  if (!reply.version) return { ...empty, error: 'Missing release version' };
  const tagName = 'v' + reply.version;
  return { hasUpdate: true, currentVersion, latestRelease: {
    version: reply.version, tagName, name: tagName, body: reply.releaseNotes || '',
    required: reply.required, htmlUrl: getReleaseUrl(tagName),
    publishedAt: reply.releaseDate || '', assets: [],
  } };
}
