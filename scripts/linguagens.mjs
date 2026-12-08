import { writeFileSync } from 'node:fs';

const projects = [
  ['Advog · API', 'TPPE-2026-2-G4/advog-api'],
  ['Advog · interface', 'TPPE-2026-2-G4/advog-web'],
  ['METRA', 'unb-bd2-2026-2-grupo-4/METRA'],
  ['UnBordo', 'FGA0138-MDS-Ajax/2024.2-Wunjo'],
];
const colors = ['#f0b699','#c4a7de','#88c4be','#e6d397','#b3bace','#896578'];
const escape = s => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const headers = { 'User-Agent': 'arthurevg-profile' };
if (process.env.GH_TOKEN) headers.Authorization = 'Bearer '+process.env.GH_TOKEN;
const rows = await Promise.all(projects.map(async ([name,repo])=>{
  const r=await fetch('https://api.github.com/repos/'+repo+'/languages',{headers});
  if(!r.ok) throw Error(repo+' HTTP '+r.status);
  const entries=Object.entries(await r.json()).sort((a,b)=>b[1]-a[1]);
  if(!entries.length) throw Error('Dados ausentes em '+repo);
  return {name,entries};
}));
const languages=[...new Set(rows.flatMap(row=>row.entries.slice(0,2).map(([lang])=>lang)))];
const palette=new Map(languages.map((lang,i)=>[lang,colors[i%5]]));
const svg=['<svg xmlns="http://www.w3.org/2000/svg" width="840" height="284" viewBox="0 0 840 284" role="img" aria-labelledby="t"><title id="t">Linguagens por projeto, proporção de bytes por repositório</title><rect width="840" height="284" rx="14" fill="#30222d"/><g font-family="system-ui,sans-serif">'];
rows.forEach(({name,entries},i)=>{
  const total=entries.reduce((sum,[,bytes])=>sum+bytes,0);
  const y=38+i*64;
  svg.push('<text x="22" y="'+y+'" font-size="19" fill="#fff5eb">'+name+'</text>');
  let x=198;
  for(const [lang,bytes] of entries){
    const width=616*bytes/total;
    svg.push('<rect x="'+x.toFixed(2)+'" y="'+(y-12)+'" width="'+width.toFixed(2)+'" height="12" fill="'+(palette.get(lang)||colors[5])+'"/>');x+=width;
  }
  const top=entries.slice(0,2).map(([lang,n])=>escape(lang)+' '+(n/total<0.01?'&lt;1':Math.round(n/total*100))+'%').join('  ·  ');
  svg.push('<text x="198" y="'+(y+20)+'" font-size="15" fill="#eddbdf">'+top+'</text>');
});
svg.push('</g></svg>');
writeFileSync(new URL('../assets/linguagens.svg',import.meta.url),svg.join('\n')+'\n');
