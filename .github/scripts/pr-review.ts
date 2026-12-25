import { execFileSync } from 'node:child_process';

const COMMENT_MARKER = '<!-- tessera-ai-pr-review -->';
const MAX_DIFF_CHARS = 80_000;
const REQUEST_TIMEOUT_MS = 45_000;

const EXCLUDED_PATHSPECS = [
  ':(exclude)*.lock',
  ':(exclude)bun.lockb',
  ':(exclude)package-lock.json',
  ':(exclude)pnpm-lock.yaml',
  ':(exclude)yarn.lock',
  ':(exclude)*/dist/*',
  ':(exclude)*/release/*',
  ':(exclude)*.zip',
  ':(exclude)*.png',
  ':(exclude)*.jpg',
  ':(exclude)*.jpeg',
  ':(exclude)*.webp',
  ':(exclude)*.svg',
];

function getRequiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function getDiff(baseSha: string, headSha: string): { diff: string; isTruncated: boolean } {
  const rawDiff = execFileSync(
    'git',
    ['diff', `${baseSha}...${headSha}`, '--', '.', ...EXCLUDED_PATHSPECS],
    { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 },
  );

  if (rawDiff.length <= MAX_DIFF_CHARS) {
    return { diff: rawDiff, isTruncated: false };
  }
  return { diff: rawDiff.slice(0, MAX_DIFF_CHARS), isTruncated: true };
}

async function generateReview(params: {
  apiKey: string;
  model: string;
  thinkingLevel: string;
  prTitle: string;
  diff: string;
  isTruncated: boolean;
}): Promise<string> {
  const systemPrompt = [
    'You are a pragmatic senior software engineer reviewing a Pull Request for Tessera-Auth (a local-first, end-to-end encrypted bookmark manager with a Fastify API, React web app, and browser extension).',
    'Focus ONLY on high-signal issues:',
    '1. Bugs, race conditions, and unhandled edge cases',
    '2. Security, auth, crypto/E2EE leaks, or secret exposure',
    '3. Backward compatibility for existing production users (e.g., keeping kdf_version=1 & 2, sync APIs, and DB schemas compatible)',
    '4. Missing validation or broken error handling',
    'Skip nitpicks, formatting, and praise. Keep the review concise using bullet points with file paths.',
    'If the diff looks solid with no major issues, say so in 1-2 short sentences.',
  ].join('\n');

  const truncationNote = params.isTruncated
    ? `\n\n[Note: diff was truncated to the first ${MAX_DIFF_CHARS} characters.]`
    : '';

  const userPrompt = `PR Title: ${params.prTitle}\n\nDiff:\n\`\`\`diff\n${params.diff}\n\`\`\`${truncationNote}`;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(params.model)}:generateContent`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': params.apiKey,
    },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 1200,
        thinkingConfig: {
          thinkingLevel: params.thinkingLevel,
        },
      },
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(`Gemini API failed (${response.status}): ${errorBody.slice(0, 500)}`);
  }

  const data = (await response.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };

  const reviewText = data.candidates?.[0]?.content?.parts
    ?.map((part) => part.text ?? '')
    .join('')
    .trim();

  if (!reviewText) {
    throw new Error('Gemini API returned an empty review response.');
  }

  return reviewText;
}

async function upsertPrComment(params: {
  token: string;
  repository: string;
  prNumber: string;
  body: string;
}): Promise<void> {
  const headers = {
    Authorization: `Bearer ${params.token}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'X-GitHub-Api-Version': '2022-11-28',
  };

  const listUrl = `https://api.github.com/repos/${params.repository}/issues/${params.prNumber}/comments?per_page=100`;
  const listRes = await fetch(listUrl, {
    headers,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!listRes.ok) {
    throw new Error(`Failed to list PR comments (${listRes.status})`);
  }

  const comments = (await listRes.json()) as Array<{ id: number; body?: string }>;
  const existing = comments.find((c) => c.body?.includes(COMMENT_MARKER));

  const targetUrl = existing
    ? `https://api.github.com/repos/${params.repository}/issues/comments/${existing.id}`
    : `https://api.github.com/repos/${params.repository}/issues/${params.prNumber}/comments`;

  const saveRes = await fetch(targetUrl, {
    method: existing ? 'PATCH' : 'POST',
    headers,
    body: JSON.stringify({ body: params.body }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!saveRes.ok) {
    const errText = await saveRes.text();
    throw new Error(`Failed to post PR comment (${saveRes.status}): ${errText.slice(0, 500)}`);
  }
}

async function main(): Promise<void> {
  const apiKey = process.env['GEMINI_API_KEY']?.trim();
  if (!apiKey) {
    console.log('GEMINI_API_KEY secret is not configured; skipping automated PR review.');
    return;
  }

  const model = process.env['GEMINI_MODEL']?.trim() || 'gemini-helium';
  const thinkingLevel = process.env['GEMINI_THINKING_LEVEL']?.trim() || 'low';
  const token = getRequiredEnv('GITHUB_TOKEN');
  const repository = getRequiredEnv('GITHUB_REPOSITORY');
  const prNumber = getRequiredEnv('PR_NUMBER');
  const prTitle = process.env['PR_TITLE']?.trim() || `PR #${prNumber}`;
  const baseSha = getRequiredEnv('PR_BASE_SHA');
  const headSha = getRequiredEnv('PR_HEAD_SHA');

  const { diff, isTruncated } = getDiff(baseSha, headSha);
  if (!diff.trim()) {
    console.log('No reviewable code changes found in diff; skipping.');
    return;
  }

  const reviewText = await generateReview({
    apiKey,
    model,
    thinkingLevel,
    prTitle,
    diff,
    isTruncated,
  });
  const body = [
    COMMENT_MARKER,
    `### Automated PR Review (\`${model}\`)`,
    '',
    reviewText,
    '',
    `---`,
    `_Updated automatically for commit \`${headSha.slice(0, 7)}\`${isTruncated ? ' (diff truncated at 80k chars)' : ''}._`,
  ].join('\n');

  await upsertPrComment({ token, repository, prNumber, body });
  console.log(`Posted automated PR review comment on #${prNumber}.`);
}

await main();
