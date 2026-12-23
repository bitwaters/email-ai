// Only tests opt in to an ephemeral Node inspector on their own isolated
// Electron process. No test switches or confirmation bypass in the app.
export async function main(app, expression) {
  const socket = new WebSocket(app.inspector)
  try {
    return await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('主进程未答复')), 5000)
      socket.onopen = () =>
        socket.send(
          JSON.stringify({
            id: 1,
            method: 'Runtime.evaluate',
            params: { expression, returnByValue: true }
          })
        )
      socket.onmessage = (e) => {
        const m = JSON.parse(e.data)
        if (m.id !== 1) return
        clearTimeout(timeout)
        if (m.result.exceptionDetails) reject(Error(m.result.result.description))
        else resolve(m.result.result.value)
      }
    })
  } finally {
    socket.close()
  }
}
export const nativeDecision = (app, result = 1) =>
  main(
    app,
    `(()=>{
 const {dialog}=process.mainModule.require('electron')
 const original=dialog.showMessageBox
 dialog.showMessageBox=async(win,options)=>{
 dialog.showMessageBox=original
 globalThis.lastQuestion=options
 return {response:${result}}
 }
 return true
})()`
  )
