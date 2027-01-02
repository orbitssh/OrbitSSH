<p align="center">
  <img src="public/icon.png" width="96" height="96" alt="OrbitSSH">
</p>

<h1 align="center">OrbitSSH</h1>

<p align="center"><strong>サーバーへの接続、ファイル転送、チームでのホスト共有をひとつのアプリで。</strong></p>

<p align="center">
  <a href="https://orbitssh.com">公式サイト</a> ·
  <a href="https://github.com/orbitssh/OrbitSSH/releases/tag/v0.0.26-beta.1"><strong>v0.0.26-beta.1 をダウンロード</strong></a> ·
  <a href="https://github.com/orbitssh/OrbitSSH/releases">リリース</a> ·
  <a href="https://github.com/orbitssh/OrbitSSH/issues">問題を報告</a> ·
  <a href="LICENSE">GPL-3.0-or-later</a>
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文</a> · <strong>日本語</strong>
</p>

OrbitSSH は macOS、Windows、Linux 向けのオープンソース SSH クライアントです。障害の調査中に、一方のペインでコマンドを実行し、もう一方でログを確認しながら、SFTP で設定ファイルを転送できます。ローカルでのホスト管理はログイン不要です。クラウドバックアップやチーム機能を使うときに OrbitSSH アカウントでログインしてください。

## 初めて接続する

1. [リリース一覧](https://github.com/orbitssh/OrbitSSH/releases)から、お使いの環境に合うファイルを選びます。Apple シリコン搭載 Mac では、末尾が `mac-arm64.dmg` のファイルを選んでください。該当するファイルがない場合は、下記の手順でソースから起動できます。
2. 新しいホストを追加し、アドレス、ポート、ユーザー名を入力します。認証にはパスワードまたは SSH 鍵を選択します。
3. 初回接続時には、信頼できる経路で入手したサーバーのフィンガープリントと照合してから接続を許可します。**SFTP** を開くとリモートのファイルを参照できます。

## 主な使い方

| 目的 | 操作 |
| --- | --- |
| 複数のサーバーを管理する | ホストをプロジェクトごとに分類し、ターミナルを分割して表示します。よく使うコマンドはスニペットに保存できます。 |
| ファイルを転送する | SFTP でファイルを送受信できます。リモートサービスへの接続には SSH ポートフォワーディングを使えます。 |
| 個人データをバックアップする | 専用のパスワードを設定すると、保管庫を端末上で暗号化してからアップロードします。復元に必要なパスワードは大切に保管してください。 |
| チームで作業する | チームのワークスペースに切り替えると、権限に応じて共有ホストにアクセスできます。 |
| 障害を調査する | AI アシスタントにターミナル出力の説明を依頼できます。変更を承認する前に、対象ホストとコマンドを確認してください。 |

### アプリロックと緊急用パスワード

ロック画面で緊急用パスワードを入力すると、現在の接続が切断され、独立したワークスペースが開きます。端末上の元のデータを削除するかどうかは個別に設定できます。クラウドバックアップは保持、非表示、削除から選べます。

> **削除は取り消せません。** まずテスト用のデータで動作を確認し、削除を有効にする前に別の場所にもバックアップを保存してください。

## ソースから起動する

Node.js 22.13 以降の 22.x 系、または Node.js 24 以降、npm、お使いの OS 用のネイティブビルドツールを用意してください。クライアントは Electron、React、TypeScript、xterm.js を使用しています。

```sh
git clone https://github.com/orbitssh/OrbitSSH.git
cd OrbitSSH
npm ci
npm run dev
```

ローカルのパッケージ作成と macOS のアドホック署名テストについては、[各 OS のビルド手順](CONTRIBUTING.md#build--package)を参照してください。

`npm run verify:orbit` で OrbitSSH の回帰テストを実行できます。[問題を報告する](https://github.com/orbitssh/OrbitSSH/issues)際は、OS、アプリのバージョン、再現手順を記載し、ログやスクリーンショットから認証情報とホストを特定できる情報を削除してください。

## 謝辞

OrbitSSH の開発にあたり、[Netcatty](https://github.com/binaricat/Netcatty) のソースコードを参考にしました。コードを公開し、プロジェクトの保守を続けてくださっている [binaricat](https://github.com/binaricat) さんと Netcatty のコントリビューターの皆さまに感謝します。

## ライセンス

OrbitSSH デスクトップクライアントは [GNU General Public License バージョン 3 以降](LICENSE)（`GPL-3.0-or-later`）の下で公開されています。[プロジェクトの由来とサードパーティに関する表記](NOTICE.md)もご覧ください。
