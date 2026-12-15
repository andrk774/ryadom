// Simple category illustrations for listings without a photo.
const icons={
  transport:'M3 17v-5l2-2 2-5h10l2 5 2 2v5H3Zm2-7h14M6 14h2m8 0h2M5 17v2m14-2v2',
  realty:'M2 11 12 3l10 8M5 10v11h14V10M10 21v-7h4v7',
  electronics:'M7 2h10q2 0 2 2v16q0 2-2 2H7q-2 0-2-2V4q0-2 2-2Zm3 3h4m-3 14h2',
  home:'M5 11V6q0-2 2-2h10q2 0 2 2v5M3 18v-6a2 2 0 0 1 4 0v2h10v-2a2 2 0 0 1 4 0v6H3Zm2 0v2m14-2v2',
  clothes:'M8 3 2 6l2 6 3-1v10h10V11l3 1 2-6-6-3C15 8 9 8 8 3Z',
  kids:'M8 5a3 3 0 1 0-4 4 9 9 0 1 0 16 0 3 3 0 1 0-4-4Q12 3 8 5Zm1 6v1m6-1v1m-5 3q2 2 4 0',
  hobby:'M10 16a4 4 0 1 0-8 0 4 4 0 1 0 8 0Zm12 0a4 4 0 1 0-8 0 4 4 0 1 0 8 0ZM6 16l4-8 4 8H6Zm4-8h5l3 8M8 5h4m3-1h2',
  pets:'M7 14q5-8 10 0c6 8-1 7-5 5-4 2-11 3-5-5ZM3 9a1 2 0 1 0 2 0 1 2 0 1 0-2 0Zm5-4a1 2 0 1 0 2 0 1 2 0 1 0-2 0Zm6 0a1 2 0 1 0 2 0 1 2 0 1 0-2 0Zm5 4a1 2 0 1 0 2 0 1 2 0 1 0-2 0Z',
  services:'M20 5a5 5 0 0 1-6 7L6 21l-3-3 9-8a5 5 0 0 1 7-7l-4 4 2 2Z',
  jobs:'M3 7h18v13H3ZM9 7V4h6v3M3 12q9 3 18 0M12 12v3',
  laptop:'M4 5h16v12H4ZM2 19h20M8 9h2',
  audio:'M3 14v-2a9 9 0 0 1 18 0v2M3 13h4v7H5q-2 0-2-2Zm18 0h-4v7h2q2 0 2-2Z',
  screen:'M2 4h20v13H2Zm10 13v3m-4 0h8',
  game:'M7 7h10c4 0 7 15 2 12l-4-4H9l-4 4C0 22 3 7 7 7Zm-1 5h4m-2-2v4m7-3h.2m2 2h.2'
};
export function symbol(category,title='') {
  const key=/ноутбук/i.test(title)?'laptop':/наушник/i.test(title)?'audio':/монитор|телевизор/i.test(title)?'screen':/playstation|xbox/i.test(title)?'game':category;
  return `<svg class="category-symbol" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icons[key]||icons.jobs}"/></svg>`;
}
