// Public links live below a dedicated path on the existing Kala Games site.
export const publicLinkBase = 'https://kala.games/s'
export const publicLinkHost = new URL(publicLinkBase).hostname
export const publicLinkPath = new URL(publicLinkBase).pathname

export function publicShortUrl(slug: string) {
  return `${publicLinkBase}/${encodeURIComponent(slug)}`
}
