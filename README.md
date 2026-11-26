# pixiv random

最新作品のIDを上限にしてランダムなpixiv作品を開くWebアプリです。サーバー不要・**クライアント側だけで完結**するので、GitHub Pagesなどの静的ホスティングにそのまま置けます。

閲覧できない作品(削除済み・条件不一致)は、**上限を取得し直さず**同じ範囲で再抽選します。

## 仕組み

- 存在確認は `embed.pixiv.net` の埋め込みサムネイルを `<img>` で読み込むだけで行います(CORS制約を受けません)。
- 作品種別(イラスト/漫画)やR-18判定が必要な場合は、pixivのajaxAPIを公開CORSプロキシ(r.jina.ai → allorigins → codetabs のフォールバック)経由で取得します。
- プロキシが一時的に使えない・レート制限にかかることがあります。その場合は少し待って再試行してください。

## ローカルで試す

静的ファイルをそのまま開くだけで動きます。

```powershell
python -m http.server 8000
```

ブラウザで `http://127.0.0.1:8000` を開いてください。

## GitHub Pagesで公開する

1. GitHubにリポジトリを作成して、このフォルダの中身(README以外でもOK)をpushします。
2. リポジトリの **Settings → Pages → Build and deployment → Source** で `Deploy from a branch` を選び、`main` ブランチの `/ (root)` を指定してSaveします。
3. `https://<ユーザー名>.github.io/<リポジトリ名>/` で公開されます。

pixiv側のログイン状態・年齢制限・地域制限などによって、ブラウザでの最終的な閲覧可否は変わる場合があります。
