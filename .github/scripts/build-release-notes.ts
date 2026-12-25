import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

function extractVersionFromTag(tag: string): string {
  return tag.replace(/^Tessera-extension-v?/, '').replace(/^ext-v?/, '').trim();
}

function extractChangelogSection(changelog: string, version: string): string | null {
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const headingRegex = new RegExp(`^## \\[${escaped}\\][^\\n]*$`, 'm');
  const match = headingRegex.exec(changelog);
  if (!match || match.index === undefined) return null;

  const start = match.index + match[0].length;
  const rest = changelog.slice(start);
  const nextSectionIndex = rest.search(/^## \[/m);
  const rawSection = (nextSectionIndex === -1 ? rest : rest.slice(0, nextSectionIndex)).trim();
  const withoutTrailingRule = rawSection.replace(/\n---\s*$/, '').trim();
  return withoutTrailingRule || null;
}

function getPreviousTag(currentTag: string): string | null {
  try {
    const out = execFileSync(
      'git',
      ['tag', '--sort=-creatordate', '--list', 'Tessera-extension-*'],
      { encoding: 'utf8' },
    );
    const tags = out
      .split(/\r?\n/)
      .map((t) => t.trim())
      .filter((t) => t.length > 0 && t !== currentTag);
    return tags[0] ?? null;
  } catch {
    return null;
  }
}

function generateNotesFromGitLog(currentTag: string): string {
  const prevTag = getPreviousTag(currentTag);
  const range = prevTag ? `${prevTag}..${currentTag}` : currentTag;
  const out = execFileSync('git', ['log', range, '--no-merges', '--pretty=format:%h %s'], {
    encoding: 'utf8',
  });

  const groups: Record<string, string[]> = {
    Added: [],
    Fixed: [],
    Changed: [],
    Security: [],
    Other: [],
  };

  for (const line of out.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^[0-9a-f]+\s+feat(\(|:|!)/i.test(trimmed)) {
      groups.Added.push(`- ${trimmed}`);
    } else if (/^[0-9a-f]+\s+fix(\(|:|!)/i.test(trimmed)) {
      groups.Fixed.push(`- ${trimmed}`);
    } else if (/^[0-9a-f]+\s+(security|sec)(\(|:|!)/i.test(trimmed)) {
      groups.Security.push(`- ${trimmed}`);
    } else if (/^[0-9a-f]+\s+(refactor|perf|style|docs|chore|ci)(\(|:|!)/i.test(trimmed)) {
      groups.Changed.push(`- ${trimmed}`);
    } else {
      groups.Other.push(`- ${trimmed}`);
    }
  }

  const sections: string[] = [];
  for (const [label, items] of Object.entries(groups)) {
    if (items.length === 0) continue;
    sections.push(`### ${label}\n${items.join('\n')}`);
  }

  return sections.length > 0 ? sections.join('\n\n') : `Release \`${currentTag}\`.`;
}

const tag = process.env['GITHUB_REF_NAME']?.trim() || process.argv[2]?.trim() || '';
if (!tag) {
  throw new Error('Missing release tag name (GITHUB_REF_NAME or CLI arg).');
}

const version = extractVersionFromTag(tag);
const changelog = readFileSync('CHANGELOG.md', 'utf8');
const changelogSection = extractChangelogSection(changelog, version);

const body = changelogSection
  ? changelogSection
  : generateNotesFromGitLog(tag);

const fullNotes = [
  body,
  '',
  '### Downloads',
  `- Chrome / Brave / Edge: \`tessera-chrome-v${version}.zip\``,
  `- Firefox / Zen: \`tessera-firefox-v${version}.zip\``,
].join('\n');

writeFileSync('release-notes.md', `${fullNotes}\n`, 'utf8');
console.log(
  `Generated release-notes.md for ${tag} (${changelogSection ? 'from CHANGELOG.md' : 'from git log'}).`,
);
