// Links for the About page and the footer credit.
// Only https links are shown (no email, by Prax's choice); a link without a real address is hidden.
export const makerLinks = [
  {id: 'github', label: 'GitHub', handle: 'praxstack', url: 'https://github.com/praxstack/'},
  {id: 'x-personal', label: 'X', handle: '@0xPraxLannister', url: 'https://x.com/0xPraxLannister'},
  {id: 'linkedin', label: 'LinkedIn', handle: 'prakharshekhar', url: 'https://www.linkedin.com/in/prakharshekhar/'},
  {id: 'portfolio', label: 'Portfolio', handle: 'prax-portfolio-one.vercel.app', url: 'https://prax-portfolio-one.vercel.app/'},
  {id: 'x-app', label: 'AskTheMove on X', handle: '@AskTheMove', url: 'https://x.com/AskTheMove'},
];

export function visibleLinks(links = makerLinks) {
  return links.filter(link => typeof link.url === 'string' && /^https:\/\//.test(link.url));
}
