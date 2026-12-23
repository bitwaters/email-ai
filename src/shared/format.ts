export const families = [
  'sans-serif',
  'Microsoft YaHei',
  'SimSun',
  'KaiTi',
  'Arial',
  'Georgia',
  'Times New Roman',
  'monospace'
]
export const points = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 32, 36, 48]
export function validLink(s: string) {
  if (!/^https?:\/\/[^\s<>]+$/i.test(s) || s.length > 2048) return false
  try {
    const u = new URL(s)
    return !u.username && !u.password
  } catch {
    return false
  }
}
