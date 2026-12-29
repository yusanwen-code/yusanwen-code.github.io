---
title: "計画を一度に検証できる変更単位に分ける"
slug: "sdd-slice"
date: 2026-10-04T10:00:00+08:00
draft: false
image: /images/sdd-slice-photo.jpg
tags: ["Vibe Coding", "SDD", "TDD"]
categories: ["AI"]
---

一括取り込みは三段階に分けられる。最初はファイルをアップロードし、プレビューでエラーを見られるようにする。次に確認後の書き込みをつなぎ、新規の連絡先だけのファイルで試す。最後に確認の同時実行、通信の再試行、途中の失敗を扱う。

最初の段階でも受け入れ確認はできる。間違いのある CSV を画面から送り、表示されたエラー行と元のファイルが一致するか調べる。この小さな変更で解析器、API、画面のすべてに触れるため、フィールド名や行番号のずれを早く発見できる。バックエンドをすべて書いた後では、原因を探す範囲が広がる。

各タスクに「変更をどう証明するか」を一行残す。例えば「3行目のメールアドレスが空のサンプルを送り、画面に3行目が表示され、確認ボタンが出ないこと」。レビュアーも同じ手順を試せる。

> カバー写真：[Dr ian mitchell / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Kanban_board_example.jpg) · [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)（縮小・圧縮）
