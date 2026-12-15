const copy = {
  "zh-CN": ["取消", "退出 OrbitSSH", "退出将断开连接并停止传输，未保存的内容可能丢失。重新打开仍需解锁。"],
  "zh-TW": ["取消", "結束 OrbitSSH", "結束將中斷連線並停止傳輸，未儲存的內容可能遺失。重新開啟仍需解鎖。"],
  en: ["Cancel", "Quit OrbitSSH", "Quitting disconnects sessions and stops transfers. Unsaved changes may be lost. You’ll still need to unlock the app when you reopen it."],
  es: ["Cancelar", "Salir de OrbitSSH", "Se cerrarán las conexiones y se detendrán las transferencias. Puedes perder cambios sin guardar. Tendrás que desbloquear la aplicación al volver a abrirla."],
  ru: ["Отмена", "Выйти из OrbitSSH", "Подключения будут закрыты, а передача файлов остановлена. Несохранённые изменения могут быть потеряны. При повторном запуске потребуется разблокировка."],
};

function createLockedQuit({ getState, getWindows, isQuitting, confirm, commitQuit, devOrigin }) {
  let pending = false;
  function owner({ sender, senderFrame }) {
    if (!senderFrame || sender.isDestroyed() || senderFrame !== sender.mainFrame) return;
    const url = new URL(senderFrame.url);
    const packaged = url.protocol === "app:" && url.host === "netcatty";
    if (!packaged && !(devOrigin && url.origin === new URL(devOrigin).origin)) return;
    return getWindows().find(win => !win.isDestroyed() && win.webContents === sender);
  }
  return async (event, locale) => {
    if (pending || isQuitting()) return false;
    const state = getState();
    if (!state?.locked) return false;
    const win = owner(event);
    if (!win) return false;
    pending = true;
    try {
      const [cancel, quit, detail] = typeof locale === "string" && Object.hasOwn(copy, locale)
        ? copy[locale] : copy.en;
      // A native sheet stays above the lock overlay. No editor or transfer metadata.
      const { response } = await confirm(win, {
        type: "warning", title: "OrbitSSH", message: quit, detail,
        buttons: [cancel, quit], defaultId: 0, cancelId: 0, noLink: true,
      });
      const current = getState();
      if (response !== 1 || isQuitting() || !current?.locked ||
          current.version !== state.version || owner(event) !== win) return false;
      // The explicit warning replaces the normal dirty-window UI for this quit only.
      commitQuit();
      return true;
    } finally {
      pending = false;
    }
  };
}
module.exports = { createLockedQuit };
