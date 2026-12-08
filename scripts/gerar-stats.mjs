import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const USER = process.env.GITHUB_USER || 'arthurevg';
const TOKEN = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';

// Ignora arquivos de build/infra que poluem a visão de linguagens de programação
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

// Limite de estrelas para repositórios externos (evita que 1 PR em um projeto gigante distorça o gráfico)
const EXTERNAL_REPO_MAX_STARS = 100;

const MONTHS_PT = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

const THEMES = {
  dark: {
    file: '../assets/stats-dark.svg',
    cardBg: '#291b26',
    cardBorder: '#5f4054',
    tileBg: '#362332',
    tileBorder: '#523648',
    title: '#fbf4eb',
    eyebrow: '#efc6b4',
    muted: '#cdb7c1',
    accent: '#efa58d',
    barTrack: '#3d2838',
    barMuted: '#684459',
    barMid: '#b75a45',
    barPeak: '#efa58d',
    langColors: ['#efa58d', '#88c4be', '#e6d397', '#c4a7de', '#b3bace', '#d98c9d'],
  },
  light: {
    file: '../assets/stats-light.svg',
    cardBg: '#f8f4ed',
    cardBorder: '#d7cbc2',
    tileBg: '#efe7dc',
    tileBorder: '#dfd3c8',
    title: '#291b26',
    eyebrow: '#9c2f1b',
    muted: '#5d4d55',
    accent: '#b73a23',
    barTrack: '#e6dcd0',
    barMuted: '#c9b4a8',
    barMid: '#c4684d',
    barPeak: '#9c2f1b',
    langColors: ['#b73a23', '#2d6a66', '#8d6219', '#6d3f7a', '#3d5a80', '#9e4765'],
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
    throw new Error('GH_TOKEN ausente: defina GH_TOKEN para consultar a API GraphQL do GitHub.');
  }

  const query = `
    query($login: String!) {
      user(login: $login) {
        allPublicRepos: repositories(first: 1, ownerAffiliations: OWNER, privacy: PUBLIC) {
          totalCount
        }
        ownRepos: repositories(first: 100, ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC) {
          nodes {
            nameWithOwner
            stargazerCount
            languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
              edges {
                size
                node { name }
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
                node { name }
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

  // 1. Dias de contribuição, dias ativos, maior sequência e buckets mensais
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

  // Pega exatamente os últimos 12 meses fechados/atuais
  const sortedMonths = [...monthMap.entries()].sort(([a], [b]) => a.localeCompare(b));
  const last12 = sortedMonths.slice(-12).map(([ym, total]) => {
    const monthIndex = Number(ym.slice(5, 7)) - 1;
    return { ym, label: MONTHS_PT[monthIndex] || ym.slice(5, 7), total };
  });

  // 2. Agregação equilibrada de linguagens (normalizada por repositório)
  const ownNodes = (user.ownRepos?.nodes || []).filter(Boolean);
  const contribNodes = (user.contributedRepos?.nodes || []).filter(
    (repo) => repo && (repo.stargazerCount || 0) < EXTERNAL_REPO_MAX_STARS
  );

  const seen = new Set();
  const langWeights = new Map();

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
    }
  }

  const sortedLangs = [...langWeights.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6);

  const weightSum = sortedLangs.reduce((sum, [, w]) => sum + w, 0) || 1;
  const rawLangs = sortedLangs.map(([name, weight]) => {
    const exact = (weight / weightSum) * 100;
    return { name, pct: exact, floor: Math.floor(exact), rem: exact - Math.floor(exact) };
  });
  let remainder = 100 - rawLangs.reduce((sum, item) => sum + item.floor, 0);
  for (const item of [...rawLangs].sort((a, b) => b.rem - a.rem)) {
    if (remainder <= 0) break;
    item.floor += 1;
    remainder -= 1;
  }
  const languages = rawLangs.map(({ name, pct, floor }) => ({
    name,
    pct,
    displayPct: floor,
  }));

  return {
    totalContributions: user.contributionsCollection.contributionCalendar.totalContributions,
    activeDays,
    longestStreak,
    publicRepos: user.allPublicRepos?.totalCount || 0,
    monthly: last12,
    languages,
  };
}

function renderCardSVG(data, theme) {
  const W = 920;
  const H = 272;
  const leftW = 472;
  const gap = 16;
  const rightX = leftW + gap;
  const rightW = W - rightX;

  // Tiles KPI do card esquerdo
  const kpis = [
    { value: String(data.totalContributions), label: 'Contribuições' },
    { value: String(data.activeDays), label: 'Dias ativos' },
    { value: `${data.longestStreak}d`, label: 'Maior sequência' },
  ];

  const tileW = 136;
  const tileGap = 10;
  const tileStartX = 22;

  const kpiSvg = kpis
    .map((kpi, i) => {
      const tx = tileStartX + i * (tileW + tileGap);
      return `
    <g>
      <rect x="${tx}" y="52" width="${tileW}" height="62" rx="10" fill="${theme.tileBg}" stroke="${theme.tileBorder}" stroke-width="1"/>
      <text x="${tx + 14}" y="82" font-family="'Segoe UI', -apple-system, BlinkMacSystemFont, Arial, sans-serif" font-size="24" font-weight="700" fill="${theme.title}">${esc(kpi.value)}</text>
      <text x="${tx + 14}" y="102" font-family="'Segoe UI', -apple-system, BlinkMacSystemFont, Arial, sans-serif" font-size="11.5" font-weight="500" fill="${theme.muted}">${esc(kpi.label)}</text>
    </g>`;
    })
    .join('');

  // Gráfico de barras mensais (12 meses)
  const maxMonth = Math.max(...data.monthly.map((m) => m.total), 1);
  const chartX = 24;
  const chartBottom = 222;
  const chartMaxH = 60;
  const slotW = 35.33;
  const barW = 20;

  const barsSvg = data.monthly
    .map((m, i) => {
      const bx = chartX + i * slotW + (slotW - barW) / 2;
      const ratio = m.total / maxMonth;
      const bh = m.total > 0 ? Math.max(6, Math.round(ratio * chartMaxH)) : 4;
      const by = chartBottom - bh;
      const fill =
        m.total === 0
          ? theme.barTrack
          : ratio >= 0.72
            ? theme.barPeak
            : ratio >= 0.35
              ? theme.barMid
              : theme.barMuted;
      const labelX = bx + barW / 2;
      const valueLabel =
        m.total === maxMonth && m.total > 0
          ? `<text x="${labelX.toFixed(1)}" y="${(by - 5).toFixed(1)}" text-anchor="middle" font-family="Consolas, monospace" font-size="10" font-weight="600" fill="${theme.eyebrow}">${m.total}</text>`
          : '';
      return `
      ${valueLabel}
      <rect x="${bx.toFixed(1)}" y="${by}" width="${barW}" height="${bh}" rx="4" fill="${fill}"/>
      <text x="${labelX.toFixed(1)}" y="${chartBottom + 16}" text-anchor="middle" font-family="Consolas, monospace" font-size="10.5" fill="${theme.muted}">${esc(m.label)}</text>`;
    })
    .join('');

  // Barra segmentada de linguagens (card direito)
  const segX = rightX + 22;
  const segY = 76;
  const segW = rightW - 44;
  const segH = 14;
  let curX = segX;

  const segmentsSvg = data.languages
    .map((lang, i) => {
      const w = i === data.languages.length - 1 ? segX + segW - curX : (segW * lang.pct) / 100;
      const rect = `<rect x="${curX.toFixed(2)}" y="${segY}" width="${Math.max(0, w).toFixed(2)}" height="${segH}" fill="${theme.langColors[i % theme.langColors.length]}"/>`;
      curX += w;
      return rect;
    })
    .join('');

  // Legenda 2 colunas × 3 linhas (alinhamento exato dentro dos 388px internos)
  const legendSvg = data.languages
    .map((lang, i) => {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const lx = rightX + 22 + col * 202;
      const ly = 122 + row * 38;
      const color = theme.langColors[i % theme.langColors.length];
      const pctText = lang.pct < 1 ? '<1%' : `${lang.displayPct ?? Math.round(lang.pct)}%`;
      return `
    <g>
      <circle cx="${lx + 6}" cy="${ly - 4}" r="5" fill="${color}"/>
      <text x="${lx + 19}" y="${ly}" font-family="'Segoe UI', -apple-system, BlinkMacSystemFont, Arial, sans-serif" font-size="14" font-weight="600" fill="${theme.title}">${esc(lang.name)}</text>
      <text x="${lx + 186}" y="${ly}" text-anchor="end" font-family="Consolas, monospace" font-size="13" fill="${theme.muted}">${pctText}</text>
      <line x1="${lx}" y1="${ly + 12}" x2="${lx + 186}" y2="${ly + 12}" stroke="${theme.tileBorder}" stroke-width="1" opacity="0.6"/>
    </g>`;
    })
    .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="stats-title stats-desc">
  <title id="stats-title">Resumo de atividade e linguagens de ${esc(USER)} no GitHub</title>
  <desc id="stats-desc">${data.totalContributions} contribuições nos últimos 12 meses em ${data.activeDays} dias ativos, maior sequência de ${data.longestStreak} dias, e distribuição de linguagens mais usadas.</desc>
  <defs>
    <clipPath id="lang-bar-clip">
      <rect x="${segX}" y="${segY}" width="${segW}" height="${segH}" rx="7"/>
    </clipPath>
  </defs>

  <!-- Card esquerdo: Atividade -->
  <rect x="0.75" y="0.75" width="${leftW - 1.5}" height="${H - 1.5}" rx="14" fill="${theme.cardBg}" stroke="${theme.cardBorder}" stroke-width="1.5"/>
  <rect x="22" y="25" width="16" height="2.5" rx="1.25" fill="${theme.accent}"/>
  <text x="46" y="30" font-family="Consolas, 'SFMono-Regular', Menlo, monospace" font-size="12" font-weight="600" letter-spacing="1.6" fill="${theme.eyebrow}">ATIVIDADE (12 MESES)</text>
  ${kpiSvg}

  <text x="24" y="136" font-family="'Segoe UI', -apple-system, BlinkMacSystemFont, Arial, sans-serif" font-size="11.5" font-weight="600" fill="${theme.muted}">Ritmo mensal de contribuições</text>
  <line x1="24" y1="${chartBottom}" x2="${leftW - 24}" y2="${chartBottom}" stroke="${theme.tileBorder}" stroke-width="1"/>
  ${barsSvg}
  <text x="24" y="256" font-family="'Segoe UI', -apple-system, BlinkMacSystemFont, Arial, sans-serif" font-size="10.5" fill="${theme.muted}">Atualizado via GitHub Actions · dados públicos</text>

  <!-- Card direito: Linguagens -->
  <rect x="${rightX + 0.75}" y="0.75" width="${rightW - 1.5}" height="${H - 1.5}" rx="14" fill="${theme.cardBg}" stroke="${theme.cardBorder}" stroke-width="1.5"/>
  <rect x="${rightX + 22}" y="25" width="16" height="2.5" rx="1.25" fill="${theme.accent}"/>
  <text x="${rightX + 46}" y="30" font-family="Consolas, 'SFMono-Regular', Menlo, monospace" font-size="12" font-weight="600" letter-spacing="1.6" fill="${theme.eyebrow}">LINGUAGENS MAIS USADAS</text>
  <text x="${rightX + 22}" y="58" font-family="'Segoe UI', -apple-system, BlinkMacSystemFont, Arial, sans-serif" font-size="12" fill="${theme.muted}">Média balanceada entre repositórios próprios e de equipe</text>

  <rect x="${segX}" y="${segY}" width="${segW}" height="${segH}" rx="7" fill="${theme.barTrack}"/>
  <g clip-path="url(#lang-bar-clip)">
    ${segmentsSvg}
  </g>
  ${legendSvg}

  <text x="${rightX + 22}" y="256" font-family="'Segoe UI', -apple-system, BlinkMacSystemFont, Arial, sans-serif" font-size="10.5" fill="${theme.muted}">${data.publicRepos} repositórios públicos + contribuições em organizações</text>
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
