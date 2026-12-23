// LIST paths are decoded by ImapFlow (including Modified UTF-7). A localized
// name is a display hint only. Do not trust a library's name-based guess.
type ListEntry = { path: string; name: string; listed: boolean; flags: Set<string> }
export type Folder = { remote: string; name: string; purpose?: string }
const roles = ['sent', 'drafts', 'trash', 'junk', 'archive', 'all']
export function discoverFolders(entries: ListEntry[]): Folder[] {
  const candidates = entries
    .filter((e) => e.listed && e.path && e.name)
    .map((entry) => {
      const flags = [...entry.flags].map((f) => f.toLowerCase())
      const blocked = flags.includes('\\nonexistent') || flags.includes('\\noselect')
      const matches = roles.filter((role) => flags.includes('\\' + role))
      const purpose = blocked
        ? undefined
        : entry.path.toUpperCase() === 'INBOX'
          ? 'inbox'
          : matches.length === 1
            ? matches[0]
            : undefined
      return { remote: entry.path, name: entry.name, purpose }
    })
  const paths = new Set(candidates.map((c) => c.remote))
  if (paths.size !== candidates.length) throw Error('DUPLICATE_PATH')
  const ambiguous = new Set(
    roles.filter((role) => candidates.filter((c) => c.purpose === role).length > 1)
  )
  return candidates.map((c) =>
    c.purpose && ambiguous.has(c.purpose) ? { remote: c.remote, name: c.name } : c
  )
}
