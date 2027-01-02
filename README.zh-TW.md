<p align="center">
  <img src="public/icon.png" width="96" height="96" alt="OrbitSSH">
</p>

<h1 align="center">OrbitSSH</h1>

<p align="center"><strong>在同一個桌面應用程式裡連線到伺服器、傳輸檔案，並與團隊共用主機。</strong></p>

<p align="center">
  <a href="https://orbitssh.com">官方網站</a> ·
  <a href="https://github.com/orbitssh/OrbitSSH/releases/tag/v0.0.25-beta.1"><strong>下載 v0.0.25-beta.1</strong></a> ·
  <a href="https://github.com/orbitssh/OrbitSSH/releases">版本下載</a> ·
  <a href="https://github.com/orbitssh/OrbitSSH/issues">回報問題</a> ·
  <a href="LICENSE">GPL-3.0-or-later</a>
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <strong>繁體中文</strong> · <a href="README.ja-JP.md">日本語</a>
</p>

OrbitSSH 是一款適用於 macOS、Windows 和 Linux 的開放原始碼 SSH 用戶端。排查問題時，你可以在一個窗格執行指令，在另一個窗格查看記錄，再透過 SFTP 傳輸設定檔。管理本機的主機清單無須登入，需要雲端備份或團隊協作時再登入 OrbitSSH 帳號即可。

## 第一次連線

1. 前往[版本下載](https://github.com/orbitssh/OrbitSSH/releases)，選擇適合系統的安裝檔。使用 Apple 晶片的 Mac 請選擇檔名以 `mac-arm64.dmg` 結尾的版本。若尚未提供安裝檔，可依下方步驟從原始碼執行。
2. 新增主機，填入位址、連接埠及使用者名稱，再選擇密碼或 SSH 金鑰。
3. 第一次連線時，透過可信任的管道核對伺服器指紋，確認相符後再接受。開啟 **SFTP** 即可瀏覽遠端檔案。

## 日常操作

| 工作 | 操作方式 |
| --- | --- |
| 管理多台伺服器 | 依專案將主機分組，分割終端機窗格，將常用指令儲存為指令片段。 |
| 傳輸檔案與存取服務 | 使用 SFTP 上傳或下載檔案，透過 SSH 連接埠轉送存取遠端服務。 |
| 備份個人資料 | 設定獨立的備份密碼，將保險庫在本機加密後上傳。請妥善保管密碼，還原時會用到。 |
| 團隊協作 | 切換至團隊工作區，依成員權限存取共用主機。 |
| 排查問題 | 請 AI 助理解讀終端機輸出。核准變更前，請先確認目標主機和指令內容。 |

### 應用程式鎖與脅迫密碼

設定脅迫密碼後，在鎖定畫面輸入此密碼會中斷目前的連線，並開啟獨立的工作區。你可以另行設定是否刪除本機的真實資料，並選擇保留、隱藏或刪除雲端備份。

> **刪除後無法復原。** 請先用測試資料驗證設定，啟用刪除前另存一份獨立備份。

## 從原始碼執行

請準備 Node.js 22.13 以上的 22.x 版本，或 Node.js 24 及以上版本、npm 及作業系統所需的原生編譯工具。用戶端採用 Electron、React、TypeScript 和 xterm.js。

```sh
git clone https://github.com/orbitssh/OrbitSSH.git
cd OrbitSSH
npm ci
npm run dev
```

本機安裝套件及 macOS 臨時簽章測試命令請參閱[各平台建置說明](CONTRIBUTING.md#build--package)。

執行 `npm run verify:orbit` 進行 OrbitSSH 回歸測試。[回報問題](https://github.com/orbitssh/OrbitSSH/issues)時，請附上作業系統、用戶端版本及重現步驟，並隱去記錄和螢幕截圖中的憑證與主機資訊。

## 致謝

OrbitSSH 在開發過程中參考了 [Netcatty](https://github.com/binaricat/Netcatty) 的程式碼。感謝 [binaricat](https://github.com/binaricat) 與所有 Netcatty 貢獻者公開原始碼並持續維護這個專案。

## 開放原始碼授權

OrbitSSH 桌面用戶端採用 [GNU 通用公共授權條款第 3 版或更新版本](LICENSE)（`GPL-3.0-or-later`）。詳見[專案來源與第三方聲明](NOTICE.md)。
