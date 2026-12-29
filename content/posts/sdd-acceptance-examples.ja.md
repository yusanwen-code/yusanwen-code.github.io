---
title: "要件を受け入れテストに使える例にする"
slug: "sdd-acceptance-examples"
date: 2026-09-13T10:00:00+08:00
draft: false
image: /images/sdd-acceptance-examples-photo.jpg
tags: ["Vibe Coding", "SDD", "TDD"]
categories: ["AI"]
---

仕様に「メールアドレスの重複はエラー」とあっても、二通りを区別し忘れやすい。同じファイル内に二度現れる場合と、一度しか現れないが DB に既にある場合だ。どちらも全件拒否し、理由を分けて示すと、ファイルを直すべきか既存の連絡先を確認すべきかが分かる。

小さな表を使って仕様を読み合わせてみよう。

| 入力 | プレビュー結果 | DB の変更 |
|---|---|---|
| 新しいメールアドレスが2件 | 取り込み予定2件 | なし |
| 3行目が2行目と重複 | 3行目を表示 | なし |
| 2行目のアドレスが登録済み | 2行目を表示 | なし |

もう一つ、例の脇に「行番号にはヘッダーを含める」と明記する。表計算ソフトで3行目なら画面でも3行目だ。画面側で配列の添字に1を足すと、解析時に空行を飛ばしたときにずれてしまう。

> カバー写真：[Shixart1985（Nenad Stojković） / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Desk_with_notebook_pens_and_glasses.jpg) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)（縮小・圧縮）
