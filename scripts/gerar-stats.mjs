import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const USER = process.env.GITHUB_USER || 'arthurevg';
const TOKEN = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';

const IGNORED_LANGS = new Set([
  'Makefile',
  'Procfile',
  'Dockerfile',
  'Yacc',
  'Lex',
  'Batchfile',
  'PowerShell',
  'Rich Text Format',
]);

const EXTERNAL_REPO_MAX_STARS = 100;
const MONTHS_PT = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

// Cores oficiais de linguagens do GitHub
const GITHUB_LANG_COLORS = {
  Python: '#3572A5',
  TypeScript: '#3178C6',
  JavaScript: '#f1e05a',
  'C#': '#178600',
  C: '#555555',
  'C++': '#f34b7d',
  Shell: '#89e051',
  CSS: '#663399',
  HTML: '#e34c26',
  SQL: '#e38c00',
  PLpgSQL: '#336791',
  TSQL: '#e38c00',
  Java: '#b07219',
  Go: '#00ADD8',
  Rust: '#dea584',
  PHP: '#4F5D95',
};

const FALLBACK_COLORS = ['#58a6ff', '#3fb950', '#d29922', '#bc8cff', '#f778ba', '#8b949e'];

const THEMES = {
  dark: {
    file: '../assets/stats-dark.svg',
    cardBg: '#0d1117',
    cardBorder: '#30363d',
    tileBg: '#161b22',
    tileBorder: '#21262d',
    title: '#e6edf3',
    muted: '#8b949e',
    barTrack: '#161b22',
    barLow: '#0e4429',
    barMid: '#26a641',
    barPeak: '#39d353',
    divider: '#21262d',
  },
  light: {
    file: '../assets/stats-light.svg',
    cardBg: '#ffffff',
    cardBorder: '#d0d7de',
    tileBg: '#f6f8fa',
    tileBorder: '#d8dee4',
    title: '#1f2328',
    muted: '#656d76',
    barTrack: '#ebedf0',
    barLow: '#9be9a8',
    barMid: '#40c463',
    barPeak: '#216e39',
    divider: '#e6ebf1',
  },
};

const esc = (s) =>
  String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

async function fetchGraphQLData() {
  if (!TOKEN) {
    throw new Error('GH_TOKEN ausente.');
  }

  const query = `
    query($login: String!) {
      user(login: $login) {
        ownRepos: repositories(first: 100, ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC) {
          nodes {
            nameWithOwner
            stargazerCount
            languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
              edges {
                size
                node { name color }
              }
            }
          }
        }
        contributedRepos: repositoriesContributedTo(
          first: 100
          contributionTypes: [COMMIT, PULL_REQUEST]
          includeUserRepositories: false
          privacy: PUBLIC
        ) {
          nodes {
            nameWithOwner
            stargazerCount
            languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
              edges {
                size
                node { name color }
              }
            }
          }
        }
        contributionsCollection {
          contributionCalendar {
            totalContributions
            weeks {
              contributionDays {
                date
                contributionCount
              }
            }
          }
        }
      }
    }
  `;

  const response = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
      'User-Agent': `${USER}-profile-stats`,
    },
    body: JSON.stringify({ query, variables: { login: USER } }),
  });

  if (!response.ok) {
    throw new Error(`GitHub GraphQL HTTP ${response.status}`);
  }

  const payload = await response.json();
  if (payload.errors?.length) {
    throw new Error(`GraphQL error: ${payload.errors.map((e) => e.message).join('; ')}`);
  }

  const user = payload.data?.user;
  if (!user) throw new Error(`Usuário ${USER} não encontrado.`);

  const days = user.contributionsCollection.contributionCalendar.weeks
    .flatMap((w) => w.contributionDays)
    .sort((a, b) => a.date.localeCompare(b.date));

  let activeDays = 0;
  let longestStreak = 0;
  let currentRun = 0;
  const monthMap = new Map();

  for (const day of days) {
    const count = day.contributionCount || 0;
    if (count > 0) {
      activeDays += 1;
      currentRun += 1;
      if (currentRun > longestStreak) longestStreak = currentRun;
    } else {
      currentRun = 0;
    }
    const ym = day.date.slice(0, 7);
    monthMap.set(ym, (monthMap.get(ym) || 0) + count);
  }

  const sortedMonths = [...monthMap.entries()].sort(([a], [b]) => a.localeCompare(b));
  const last12 = sortedMonths.slice(-12).map(([ym, total]) => {
    const monthIndex = Number(ym.slice(5, 7)) - 1;
    return { ym, label: MONTHS_PT[monthIndex] || ym.slice(5, 7), total };
  });

  const ownNodes = (user.ownRepos?.nodes || []).filter(Boolean);
  const contribNodes = (user.contributedRepos?.nodes || []).filter(
    (repo) => repo && (repo.stargazerCount || 0) < EXTERNAL_REPO_MAX_STARS
  );

  const seen = new Set();
  const langWeights = new Map();
  const langColors = new Map();

  for (const repo of [...ownNodes, ...contribNodes]) {
    if (!repo?.nameWithOwner || seen.has(repo.nameWithOwner)) continue;
    if (repo.nameWithOwner.toLowerCase() === `${USER}/${USER}`.toLowerCase()) continue;
    seen.add(repo.nameWithOwner);

    const edges = (repo.languages?.edges || []).filter(
      (e) => e?.node?.name && !IGNORED_LANGS.has(e.node.name) && e.size > 0
    );
    const repoTotal = edges.reduce((sum, e) => sum + e.size, 0);
    if (repoTotal === 0) continue;

    for (const edge of edges) {
      const share = edge.size / repoTotal;
      langWeights.set(edge.node.name, (langWeights.get(edge.node.name) || 0) + share);
      if (edge.node.color && !langColors.has(edge.node.name)) {
        langColors.set(edge.node.name, edge.node.color);
      }
    }
  }

  const sortedLangs = [...langWeights.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6);

  const weightSum = sortedLangs.reduce((sum, [, w]) => sum + w, 0) || 1;
  const rawLangs = sortedLangs.map(([name, weight], i) => {
    const exact = (weight / weightSum) * 100;
    const color =
      GITHUB_LANG_COLORS[name] || langColors.get(name) || FALLBACK_COLORS[i % FALLBACK_COLORS.length];
    return { name, color, pct: exact, floor: Math.floor(exact), rem: exact - Math.floor(exact) };
  });

  let remainder = 100 - rawLangs.reduce((sum, item) => sum + item.floor, 0);
  for (const item of [...rawLangs].sort((a, b) => b.rem - a.rem)) {
    if (remainder <= 0) break;
    item.floor += 1;
    remainder -= 1;
  }

  const languages = rawLangs.map(({ name, color, pct, floor }) => ({
    name,
    color,
    pct,
    displayPct: floor,
  }));

  return {
    totalContributions: user.contributionsCollection.contributionCalendar.totalContributions,
    activeDays,
    longestStreak,
    monthly: last12,
    languages,
  };
}

function renderCardSVG(data, theme) {
  const W = 920;
  const H = 228;
  const leftW = 472;
  const gap = 16;
  const rightX = leftW + gap;
  const rightW = W - rightX;

  const kpis = [
    { value: String(data.totalContributions), label: 'Contribuições' },
    { value: String(data.activeDays), label: 'Dias ativos' },
    { value: `${data.longestStreak} dias`, label: 'Maior sequência' },
  ];

  const tileW = 136;
  const tileGap = 10;
  const kpiSvg = kpis
    .map((kpi, i) => {
      const tx = 22 + i * (tileW + tileGap);
      return `
    <g>
      <rect x="${tx}" y="48" width="${tileW}" height="56" rx="8" fill="${theme.tileBg}" stroke="${theme.tileBorder}" stroke-width="1"/>
      <text x="${tx + 12}" y="74" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif" font-size="20" font-weight="600" fill="${theme.title}">${esc(kpi.value)}</text>
      <text x="${tx + 12}" y="93" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif" font-size="11.5" fill="${theme.muted}">${esc(kpi.label)}</text>
    </g>`;
    })
    .join('');

  const maxMonth = Math.max(...data.monthly.map((m) => m.total), 1);
  const chartX = 24;
  const chartBottom = 192;
  const chartMaxH = 56;
  const slotW = 35.33;
  const barW = 20;

  const barsSvg = data.monthly
    .map((m, i) => {
      const bx = chartX + i * slotW + (slotW - barW) / 2;
      const ratio = m.total / maxMonth;
      const bh = m.total > 0 ? Math.max(5, Math.round(ratio * chartMaxH)) : 3;
      const by = chartBottom - bh;
      const fill =
        m.total === 0
          ? theme.barTrack
          : ratio >= 0.72
            ? theme.barPeak
            : ratio >= 0.35
              ? theme.barMid
              : theme.barLow;
      const labelX = bx + barW / 2;
      const valueLabel =
        m.total === maxMonth && m.total > 0
          ? `<text x="${labelX.toFixed(1)}" y="${(by - 5).toFixed(1)}" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Consolas, monospace" font-size="10" fill="${theme.muted}">${m.total}</text>`
          : '';
      return `
      ${valueLabel}
      <rect x="${bx.toFixed(1)}" y="${by}" width="${barW}" height="${bh}" rx="3" fill="${fill}"/>
      <text x="${labelX.toFixed(1)}" y="${chartBottom + 16}" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Consolas, monospace" font-size="10.5" fill="${theme.muted}">${esc(m.label)}</text>`;
    })
    .join('');

  const segX = rightX + 22;
  const segY = 54;
  const segW = rightW - 44;
  const segH = 12;
  let curX = segX;

  const segmentsSvg = data.languages
    .map((lang, i) => {
      const w = i === data.languages.length - 1 ? segX + segW - curX : (segW * lang.pct) / 100;
      const rect = `<rect x="${curX.toFixed(2)}" y="${segY}" width="${Math.max(0, w).toFixed(2)}" height="${segH}" fill="${lang.color}"/>`;
      curX += w;
      return rect;
    })
    .join('');

  const legendSvg = data.languages
    .map((lang, i) => {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const lx = rightX + 22 + col * 202;
      const ly = 104 + row * 40;
      const pctText = lang.pct < 1 ? '<1%' : `${lang.displayPct ?? Math.round(lang.pct)}%`;
      return `
    <g>
      <circle cx="${lx + 5}" cy="${ly - 4}" r="5" fill="${lang.color}"/>
      <text x="${lx + 18}" y="${ly}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif" font-size="13.5" font-weight="500" fill="${theme.title}">${esc(lang.name)}</text>
      <text x="${lx + 186}" y="${ly}" text-anchor="end" font-family="ui-monospace, SFMono-Regular, Consolas, monospace" font-size="12.5" fill="${theme.muted}">${pctText}</text>
      <line x1="${lx}" y1="${ly + 13}" x2="${lx + 186}" y2="${ly + 13}" stroke="${theme.divider}" stroke-width="1"/>
    </g>`;
    })
    .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="stats-title">
  <title id="stats-title">Estatísticas e linguagens de ${esc(USER)} no GitHub</title>
  <defs>
    <clipPath id="lang-bar-clip">
      <rect x="${segX}" y="${segY}" width="${segW}" height="${segH}" rx="6"/>
    </clipPath>
  </defs>

  <rect x="0.5" y="0.5" width="${leftW - 1}" height="${H - 1}" rx="10" fill="${theme.cardBg}" stroke="${theme.cardBorder}" stroke-width="1"/>
  <text x="22" y="31" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif" font-size="14" font-weight="600" fill="${theme.title}">Últimos 12 meses</text>
  ${kpiSvg}
  <line x1="24" y1="${chartBottom}" x2="${leftW - 24}" y2="${chartBottom}" stroke="${theme.divider}" stroke-width="1"/>
  ${barsSvg}

  <rect x="${rightX + 0.5}" y="0.5" width="${rightW - 1}" height="${H - 1}" rx="10" fill="${theme.cardBg}" stroke="${theme.cardBorder}" stroke-width="1"/>
  <text x="${rightX + 22}" y="31" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif" font-size="14" font-weight="600" fill="${theme.title}">Linguagens mais usadas</text>
  <rect x="${segX}" y="${segY}" width="${segW}" height="${segH}" rx="6" fill="${theme.barTrack}"/>
  <g clip-path="url(#lang-bar-clip)">
    ${segmentsSvg}
  </g>
  ${legendSvg}
</svg>
`;
}

async function main() {
  const data = await fetchGraphQLData();
  for (const theme of Object.values(THEMES)) {
    const outPath = fileURLToPath(new URL(theme.file, import.meta.url));
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, renderCardSVG(data, theme), 'utf8');
    console.log(`Gerado: ${outPath}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
