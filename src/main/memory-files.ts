import { dialog, type BrowserWindow } from 'electron'
import { dirname } from 'node:path'
// File paths stay in the privileged processes. A fresh destination is required
// for both files so that cancelling or failing a transfer never overwrites a copy.
export async function chooseFiles(win: BrowserWindow, mode: 'export' | 'restore') {
  const choose = async (title: string, ext: string) => {
    const filters = [{ name: 'Relay', extensions: [ext] }]
    if (mode === 'export') {
      const result = await dialog.showSaveDialog(win, { title, filters, defaultPath: 'Relay.' + ext })
      return result.canceled ? undefined : result.filePath
    }
    const result = await dialog.showOpenDialog(win, { title, filters, properties: ['openFile'] })
    return result.canceled ? undefined : result.filePaths[0]
  }
  const file = await choose(mode === 'export' ? '保存加密记忆副本' : '选择加密记忆副本', 'relaymemory')
  if (!file) return
  const key = await choose(
    mode === 'export' ? '单独保管恢复密钥，请选择不同的目录' : '选择对应恢复密钥',
    'relaykey'
  )
  if (!key || file === key) return
  if (mode === 'export' && dirname(key) === dirname(file)) {
    const answer = await dialog.showMessageBox(win, {
      type: 'warning',
      message: '副本和密钥放在一起，能访问此目录的人将能读取记忆。',
      detail: '建议选择另一个位置保存密钥。',
      buttons: ['取消', '仍然分开保存为两个文件'],
      cancelId: 0,
      defaultId: 0
    })
    if (answer.response !== 1) return
  }
  return { file, key }
}
