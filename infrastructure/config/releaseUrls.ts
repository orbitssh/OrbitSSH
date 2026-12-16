import releaseRepository from './releaseRepository.json';

const repositoryPath = `${releaseRepository.owner}/${releaseRepository.repo}`;

export const RELEASE_REPOSITORY_URL = `https://github.com/${repositoryPath}`;
export const RELEASES_PAGE_URL = `${RELEASE_REPOSITORY_URL}/releases`;
export const RELEASES_API_URL = `https://api.github.com/repos/${repositoryPath}/releases`;
export const LATEST_RELEASE_API_URL = `${RELEASES_API_URL}/latest`;

/** Get the release page for a Git tag, preserving the tag's original prefix. */
export function getReleaseUrl(tagName?: string): string {
  return tagName
    ? `${RELEASES_PAGE_URL}/tag/${encodeURIComponent(tagName)}`
    : RELEASES_PAGE_URL;
}
