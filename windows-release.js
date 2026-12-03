(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.ElectroShortsRelease = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const GITHUB_OWNER = 'KapitalV';
  const GITHUB_REPO = 'videoclipper_desktop';
  const RELEASES_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;
  const LATEST_API_URL = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;
  const LATEST_JSON_URL = `${RELEASES_URL}/latest/download/latest.json`;

  const FALLBACK_RELEASE = Object.freeze({
    version: 'v1.1.2',
    sizeBytes: 792764724,
    sizeMB: 756,
    url: `${RELEASES_URL}/download/v1.1.2/ElectroShorts_1.1.2_x64_en-US.msi`,
    releasesUrl: RELEASES_URL
  });

  function formatVersion(rawVersion) {
    if (typeof rawVersion !== 'string') return FALLBACK_RELEASE.version;
    const trimmed = rawVersion.trim();
    if (!trimmed) return FALLBACK_RELEASE.version;
    return /^v/i.test(trimmed) ? `v${trimmed.slice(1)}` : `v${trimmed}`;
  }

  function formatSizeMB(bytes) {
    if (typeof bytes === 'number' && Number.isFinite(bytes) && bytes > 0) {
      return Math.round(bytes / (1024 * 1024));
    }
    return FALLBACK_RELEASE.sizeMB;
  }

  function isSafeGitHubUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
    try {
      const parsed = new URL(rawUrl.trim());
      const host = parsed.hostname.toLowerCase();
      const isAllowedHost =
        host === 'github.com' ||
        host.endsWith('.github.com') ||
        host.endsWith('.githubusercontent.com');
      if (parsed.protocol !== 'https:' || !isAllowedHost) {
        return null;
      }
      return parsed.toString();
    } catch {
      return null;
    }
  }

  function isMsiAssetUrl(rawUrl) {
    const safeUrl = isSafeGitHubUrl(rawUrl);
    if (!safeUrl) return null;
    try {
      const parsed = new URL(safeUrl);
      return parsed.pathname.toLowerCase().endsWith('.msi') ? safeUrl : null;
    } catch {
      return null;
    }
  }

  function resolveFromLatestJson(payload) {
    const rawUrl = payload && payload.platforms && payload.platforms['windows-x86_64-msi']
      ? payload.platforms['windows-x86_64-msi'].url
      : null;
    const url = isMsiAssetUrl(rawUrl);
    if (!url) return null;
    return {
      url,
      version: formatVersion(payload.version),
      sizeBytes: FALLBACK_RELEASE.sizeBytes,
      sizeMB: FALLBACK_RELEASE.sizeMB,
      releasesUrl: RELEASES_URL
    };
  }

  function resolveFromGitHubReleaseApi(release) {
    const assets = Array.isArray(release && release.assets) ? release.assets : [];
    const msiAsset =
      assets.find(asset => typeof asset?.name === 'string' && asset.name.endsWith('.msi')) ||
      assets.find(asset => typeof asset?.name === 'string' && asset.name.toLowerCase().endsWith('.msi'));

    if (!msiAsset) return null;
    const url = isMsiAssetUrl(msiAsset.browser_download_url);
    if (!url) return null;

    return {
      url,
      version: formatVersion(release.tag_name),
      sizeBytes: typeof msiAsset.size === 'number' ? msiAsset.size : FALLBACK_RELEASE.sizeBytes,
      sizeMB: formatSizeMB(msiAsset.size),
      assetName: msiAsset.name,
      releaseUrl: isSafeGitHubUrl(release.html_url) || RELEASES_URL,
      releasesUrl: RELEASES_URL
    };
  }

  function formatReleaseMeta(release) {
    const version = (release && release.version) || FALLBACK_RELEASE.version;
    const sizeMB = (release && release.sizeMB) || FALLBACK_RELEASE.sizeMB;
    return `Windows 10 / 11 (64-bit) · .msi Installer · ${version} (${sizeMB} MB)`;
  }

  function applyReleaseToDom(release, rootDoc) {
    const doc = rootDoc || (typeof document !== 'undefined' ? document : null);
    if (!doc) return;

    const resolved = { ...FALLBACK_RELEASE, ...(release || {}) };
    const metaText = formatReleaseMeta(resolved);

    doc.querySelectorAll('[data-windows-download]').forEach(el => {
      el.setAttribute('href', resolved.url);
      if (!el.getAttribute('rel')) {
        el.setAttribute('rel', 'noopener noreferrer');
      }
    });

    doc.querySelectorAll('[data-release-version]').forEach(el => {
      el.textContent = resolved.version;
    });

    doc.querySelectorAll('[data-release-size]').forEach(el => {
      el.textContent = String(resolved.sizeMB);
    });

    doc.querySelectorAll('[data-release-meta]').forEach(el => {
      el.textContent = metaText;
    });

    doc.querySelectorAll('[data-releases-link]').forEach(el => {
      el.setAttribute('href', resolved.releasesUrl || RELEASES_URL);
    });
  }

  let hydrationPromise = null;

  function hydrateWindowsDownloads(options = {}) {
    const doc = options.document || (typeof document !== 'undefined' ? document : null);
    const fetchFn = options.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);

    if (!options.force && hydrationPromise) {
      return hydrationPromise;
    }

    const task = (async () => {
      if (!fetchFn) {
        if (doc) applyReleaseToDom(FALLBACK_RELEASE, doc);
        return FALLBACK_RELEASE;
      }

      try {
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timeoutId = controller ? setTimeout(() => controller.abort(), 5000) : null;
        let response;
        try {
          response = await fetchFn(LATEST_API_URL, controller ? { signal: controller.signal } : undefined);
        } finally {
          if (timeoutId) clearTimeout(timeoutId);
        }

        if (!response || !response.ok) {
          throw new Error(`GitHub Releases API returned HTTP ${response ? response.status : 'unknown'}`);
        }

        const payload = await response.json();
        const resolved = resolveFromGitHubReleaseApi(payload);
        if (!resolved) {
          throw new Error('No Windows .msi installer asset found in latest GitHub release');
        }

        if (doc) applyReleaseToDom(resolved, doc);
        return resolved;
      } catch {
        if (doc) applyReleaseToDom(FALLBACK_RELEASE, doc);
        return FALLBACK_RELEASE;
      }
    })();

    if (!options.force) {
      hydrationPromise = task;
    }
    return task;
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => {
        hydrateWindowsDownloads();
      }, { once: true });
    } else {
      hydrateWindowsDownloads();
    }
  }

  return {
    GITHUB_OWNER,
    GITHUB_REPO,
    RELEASES_URL,
    LATEST_API_URL,
    LATEST_JSON_URL,
    FALLBACK_RELEASE,
    formatVersion,
    formatSizeMB,
    isSafeGitHubUrl,
    isMsiAssetUrl,
    resolveFromLatestJson,
    resolveFromGitHubReleaseApi,
    formatReleaseMeta,
    applyReleaseToDom,
    hydrateWindowsDownloads
  };
});
