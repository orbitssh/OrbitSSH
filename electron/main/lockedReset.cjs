"use strict";

const { execFile } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const copy = {
  "zh-CN": ["取消", "清除本机数据并重新登录", "此操作不可撤销。会清除当前工作区的本机锁、登录状态、连接配置、托管凭据和应用内备份，断开连接并停止传输。未保存或未备份的数据无法找回。云端账号、额度、订单、云备份、系统 SSH 密钥和外部文件不受影响。", "继续", "验证设备所有者并清除本机数据", "清除 OrbitSSH 当前工作区的本机数据"],
  "zh-TW": ["取消", "清除本機資料並重新登入", "無法復原。將清除目前工作區的本機鎖、登入狀態、連線設定、託管憑證和程式內備份，中斷連線和傳輸。未儲存或未備份的資料會遺失。不影響雲端帳號、額度、訂單、雲端備份、系統 SSH 金鑰或外部檔案。", "繼續", "驗證裝置擁有者並清除本機資料", "清除 OrbitSSH 目前工作區的本機資料"],
  en: ["Cancel", "Erase local data and sign in again", "This cannot be undone. The current workspace’s app lock, sign-in, connections, managed credentials and in-app backups will be removed. Transfers stop. Unsaved or unbacked data will be lost. Cloud accounts, credits, orders, cloud backups, system SSH keys and external files are unaffected.", "Continue", "Verify ownership and erase local data", "erase local data for the current OrbitSSH workspace"],
  es: ["Cancelar", "Borrar datos locales y volver a iniciar sesión", "Acción irreversible. Se borrarán el bloqueo, la sesión, conexiones, credenciales y copias internas del espacio actual. Se detendrán las transferencias. Se perderán los datos no guardados o sin copia. No afecta a la cuenta, créditos, pedidos o copias en la nube, claves SSH del sistema ni archivos externos.", "Continuar", "Verificar identidad y borrar datos locales", "borrar los datos locales del espacio actual de OrbitSSH"],
  ru: ["Отмена", "Удалить локальные данные и войти снова", "Необратимо. Будут удалены блокировка, сеанс входа, подключения, учётные данные и внутренние копии текущего пространства. Передачи остановятся. Несохранённые данные и данные без копий будут потеряны. Облачная учётная запись, баланс, заказы, облачные копии, системные ключи SSH и внешние файлы не затрагиваются.", "Далее", "Подтвердить личность и удалить данные", "удалить локальные данные текущего пространства OrbitSSH"],
};

async function authenticateOwner(reason) {
  if (process.platform !== "darwin") return false;
  const helper = path.join(process.resourcesPath, "..", "MacOS", "OrbitOwnerAuth");
  const stat = fs.lstatSync(helper);
  if (!stat.isFile() || (stat.mode & 0o022)) return false;
  return new Promise(resolve => {
    execFile(helper, [reason], { env: {}, timeout: 90000, maxBuffer: 4096 },
      (err, output) => resolve(!err && output === "verified\n"));
  });
}

function createLockedReset({ getState, getWindows, busy, confirm, authenticate, prepare, commit }) {
  let pending = false;
  return async ({sender, senderFrame}, locale) => {
    if (pending || busy()) return "cancel";
    const state = getState();
    if (!state?.locked) return "cancel";
    pending = true;
    try {
      const win = getWindows().find(w => !w.isDestroyed() && w.webContents === sender);
      function valid() {
        const current = getState();
        if (!win || win.isDestroyed() || !getWindows().includes(win) || !senderFrame ||
            sender.isDestroyed() || senderFrame !== sender.mainFrame || busy() ||
            !current?.locked || current.version !== state.version) return false;
        const url = new URL(senderFrame.url);
        return url.protocol === "app:" && url.host === "netcatty" && url.pathname === "/index.html";
      }
      if (!valid()) return "cancel";
      const [cancel, message, detail, next, erase, reason] =
        typeof locale === "string" && Object.hasOwn(copy, locale) ? copy[locale] : copy.en;
      for (const button of [next, erase]) {
        const result = await confirm(win, { type: "warning", title: "OrbitSSH", message, detail,
          buttons: [cancel, button], defaultId: 0, cancelId: 0, noLink: true });
        if (result.response !== 1 || !valid()) return "cancel";
      }
      const stage = prepare();
      if (await authenticate(reason) !== true || !valid()) return "failed";
      commit(stage);
      return "accepted";
    } catch {
      return "failed";
    } finally {
      pending = false;
    }
  };
}
module.exports = { createLockedReset, authenticateOwner };
