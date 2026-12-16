/**
 * Update Service
 *
 * GitHub API-based version comparison used by useUpdateCheck for the notification banner.
 */

import { getReleaseUrl, LATEST_RELEASE_API_URL, RELEASES_API_URL, RELEASES_PAGE_URL } from '../config/releaseUrls';

export interface ReleaseInfo {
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

/**
 * Parse version string to comparable array
 * e.g. "1.2.3" -> [1, 2, 3]
 */
function parseVersion(version: string): number[] {
  // Remove 'v' prefix if present
  const clean = version.replace(/^v/i, '');
  return clean.split('.').map((part) => {
    const num = parseInt(part, 10);
    return isNaN(num) ? 0 : num;
  });
}

/**
 * Compare two version strings
 * Returns: 1 if a > b, -1 if a < b, 0 if equal
 */
export function compareVersions(a: string, b: string): number {
  const partsA = parseVersion(a);
  const partsB = parseVersion(b);
  const maxLen = Math.max(partsA.length, partsB.length);

  for (let i = 0; i < maxLen; i++) {
    const numA = partsA[i] ?? 0;
    const numB = partsB[i] ?? 0;
    if (numA > numB) return 1;
    if (numA < numB) return -1;
  }
  return 0;
}

/**
 * Check for updates via GitHub API (compares version strings).
 * Used by useUpdateCheck for the notification banner.
 */
export async function checkForUpdates(currentVersion: string): Promise<UpdateCheckResult> {
  try {
    const options: RequestInit = {
      headers: { Accept: 'application/vnd.github.v3+json' },
      redirect: 'error',
    };
    const response = await fetch(LATEST_RELEASE_API_URL, options);

    if (response.status === 404) {
      // A 404 can also mean that the repository is inaccessible. Confirm it
      // has a readable list with no stable releases before reporting no release.
      const releaseList = await fetch(RELEASES_API_URL + '?per_page=100', options);
      if (releaseList.ok) {
        const releases: unknown = await releaseList.json();
        const hasMore = /rel="next"/i.test(releaseList.headers.get('link') ?? '');
        if (!hasMore && Array.isArray(releases) && releases.every((release) =>
          release?.prerelease === true || release?.draft === true
        )) {
          return { hasUpdate: false, currentVersion, latestRelease: null, noRelease: true };
        }
      }
    }

    if (!response.ok) {
      throw new Error(`GitHub API returned ${response.status}`);
    }

    const data = await response.json();
    const tagName = data.tag_name as string;
    const latestVersion = tagName.replace(/^v/i, '');

    const latestRelease: ReleaseInfo = {
      version: latestVersion,
      tagName,
      name: data.name || tagName,
      body: data.body || '',
      htmlUrl: getReleaseUrl(tagName),
      publishedAt: data.published_at,
      assets: (data.assets || []).map((asset: { name: string; size: number }) => ({
        name: asset.name,
        browserDownloadUrl: `${RELEASES_PAGE_URL}/download/${encodeURIComponent(tagName)}/${encodeURIComponent(asset.name)}`,
        size: asset.size,
      })),
    };

    const hasUpdate = compareVersions(latestVersion, currentVersion) > 0;

    return { hasUpdate, currentVersion, latestRelease };
  } catch (error) {
    return {
      hasUpdate: false,
      currentVersion,
      latestRelease: null,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}
