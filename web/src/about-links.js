// Links for the About page and the footer credit.
// A link with url: null is a placeholder still waiting for its address; it is not shown.
export const makerLinks = [
  {id: 'github', label: 'GitHub', handle: 'praxstack', url: 'https://github.com/praxstack'},
  {id: 'x-app', label: 'X', handle: '@AskTheMove', url: 'https://x.com/AskTheMove'},
  {id: 'x-personal', label: 'X (Prax)', handle: '', url: null}, // PLACEHOLDER: Prax's personal X profile URL
  {id: 'linkedin', label: 'LinkedIn', handle: '', url: null}, // PLACEHOLDER: Prax's LinkedIn profile URL
  {id: 'email', label: 'Email', handle: 'prax@askthemove.online', url: 'mailto:prax@askthemove.online'},
];

export function visibleLinks(links = makerLinks) {
  return links.filter(link => typeof link.url === 'string' && /^(https:\/\/|mailto:)/.test(link.url));
}
