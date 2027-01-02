import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Determine version priority:
// 1. VERSION env variable
// 2. Valid version tag (v1.2.3 format)
// 3. Short commit ID (first 7 chars of GITHUB_SHA)
// 4. package.json version as fallback
function getVersion() {
  if (process.env.VERSION) {
    return process.env.VERSION;
  }

  const refName = process.env.GITHUB_REF_NAME;
  // Check if refName is a valid version tag (e.g., v1.2.3)
  if (refName && /^v\d+\.\d+\.\d+/.test(refName)) {
    return refName.replace(/^v/, '');
  }

  // Use short commit ID
  const sha = process.env.GITHUB_SHA;
  if (sha) {
    return sha.substring(0, 7);
  }

  // Fall back to package.json version
  try {
    const pkgPath = path.join(__dirname, '..', '..', 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    return pkg.version;
  } catch {
    return '0.0.0';
  }
}

const version = getVersion();
const repo = process.env.GITHUB_REPOSITORY || 'orbitssh/OrbitSSH';
// For tag releases, use the tag; for workflow_dispatch, create a tag from version
const tag = (process.env.GITHUB_REF_NAME && /^v\d+\.\d+\.\d+/.test(process.env.GITHUB_REF_NAME))
  ? process.env.GITHUB_REF_NAME
  : `v${version}`;
const baseUrl = `https://github.com/${repo}/releases/download/${tag}`;

// Filename patterns based on electron-builder.config.cjs artifactName: '${productName}-${version}-${os}-${arch}.${ext}'
// Note: electron-builder uses different arch names for Linux packages:
// - AppImage: x64 -> x86_64, arm64 -> arm64
// - deb: x64 -> amd64, arm64 -> arm64
// - rpm: x64 -> x86_64, arm64 -> aarch64
// - pacman: x64 -> x64, arm64 -> aarch64
const files = {
  mac: {
    arm64: `OrbitSSH-${version}-mac-arm64.dmg`,
    x64: `OrbitSSH-${version}-mac-x64.dmg`
  },
  win: {
    x64: `OrbitSSH-${version}-win-x64.exe`
  },
  linux: {
    appimage: {
      x64: `OrbitSSH-${version}-linux-x86_64.AppImage`,
      arm64: `OrbitSSH-${version}-linux-arm64.AppImage`
    },
    deb: {
      x64: `OrbitSSH-${version}-linux-amd64.deb`,
      arm64: `OrbitSSH-${version}-linux-arm64.deb`
    },
    rpm: {
      x64: `OrbitSSH-${version}-linux-x86_64.rpm`,
      arm64: `OrbitSSH-${version}-linux-aarch64.rpm`
    },
    pacman: {
      x64: `OrbitSSH-${version}-linux-x64.pacman`,
      arm64: `OrbitSSH-${version}-linux-aarch64.pacman`
    }
  }
};

const preview = process.argv.includes('--preview');
const link = (label, file) => {
  if (process.env.ARTIFACTS_DIR) {
    const stat = fs.lstatSync(path.join(process.env.ARTIFACTS_DIR, file), { throwIfNoEntry: false });
    if (!stat?.isFile() || !stat.size) {
      throw new Error(`Release is missing advertised artifact: ${file}`);
    }
  }
  return `[${label}](${baseUrl}/${file})`;
};

const highlightsPath = path.join(__dirname, '..', 'release-notes', `${path.basename(tag)}.md`);
const highlights = fs.existsSync(highlightsPath) ? fs.readFileSync(highlightsPath, 'utf8').trim() : '';
if (/\p{Script=Han}/u.test(highlights)) {
  throw new Error('Please write release highlights in English.');
}

const rows = [
  '| Platform | Download |',
  '| --- | --- |',
  `| **Windows** | ${link('64-bit installer (.exe)', files.win.x64)} |`,
  `| **macOS** | ${link('Apple silicon (.dmg)', files.mac.arm64)} · ${link('Intel (.dmg)', files.mac.x64)} |`,
];
if (!preview || process.argv.includes('--ubuntu')) {
  rows.push(`| **Ubuntu / Debian (.deb)** | ${link('x64 (Intel / AMD)', files.linux.deb.x64)} · ${link('ARM64', files.linux.deb.arm64)} |`);
}
if (!preview) {
  for (const [label, packages] of [
    ['Fedora / RHEL (.rpm)', files.linux.rpm],
    ['Arch Linux (.pacman)', files.linux.pacman],
    ['Linux (AppImage)', files.linux.appimage],
  ]) {
    rows.push(`| **${label}** | ${link('x64', packages.x64)} · ${link('ARM64', packages.arm64)} |`);
  }
}

const sections = [highlights, '## Downloads', rows.join('\n')];
if (preview) {
  sections.push(
    '**Before installing** — Back up local data before testing cloud sync. Install updates manually.',
    `Windows installers are unsigned. Mac apps are ad hoc signed and have not been notarized by Apple. ${link('SHA-256 checksums', 'SHA256SUMS.txt')}`,
  );
} else {
  sections.push(`[Source code](https://github.com/${repo}/tree/${tag}) · [GPL-3.0-or-later](https://github.com/${repo}/blob/${tag}/LICENSE)`);
}
fs.writeFileSync('release_notes.md', sections.filter(Boolean).join('\n\n') + '\n');
console.log('Generated release_notes.md');
