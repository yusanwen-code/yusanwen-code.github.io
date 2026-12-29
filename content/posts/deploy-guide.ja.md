---
title: "Hugo で作ったブログを公開する手順"
slug: "deploy-guide"
date: 2024-12-15T10:30:00+08:00
draft: false
tags: ["hugo", "github-pages", "デプロイ"]
categories: ["チュートリアル"]
description: "ブログをローカルで確認し、GitHub Actions で公開する手順です。"
---

## GitHub Pages へのデプロイ

### 事前準備

1. GitHub アカウントを用意する
2. Git をインストールする
3. Hugo（Extended 版）をインストールする

### ローカルでプレビューする

```bash
# 进入博客目录
cd yusanwen-code.github.io

# 启动开发服务器
hugo server -D

# 访问 http://localhost:1313
```

### デプロイ手順

1. **GitHub リポジトリを作る**
   - ユーザーサイトなら `yourusername.github.io` という名前にする
   - プロジェクトサイトなら任意の名前でよい

2. **コードをプッシュする**
   ```bash
   git init
   git add .
   git commit -m "Initial commit"
   git branch -M main
   git remote add origin https://github.com/yourusername/yourusername.github.io.git
   git push -u origin main
   ```

3. **GitHub Pages を設定する**
   - リポジトリの Settings → Pages を開く
   - Build and deployment の Source で GitHub Actions を選ぶ

4. **デプロイ完了を待つ**
   - `main` にプッシュしたら Actions でジョブを確認する。成功すると Pages の設定画面にサイトの URL が表示される。

### 独自ドメインを使う場合

1. `static/` ディレクトリに `CNAME` ファイルを作る
2. ファイルに自分のドメイン名（例：`blog.yourdomain.com`）を書く
3. ドメイン管理サービスで `yourusername.github.io` を指す CNAME レコードを追加する
