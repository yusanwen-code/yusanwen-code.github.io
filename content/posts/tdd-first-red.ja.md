---
title: "まず失敗するテストを書く"
slug: "tdd-first-red"
date: 2026-09-20T10:00:00+08:00
draft: false
image: /images/tdd-first-red-photo.jpg
tags: ["Vibe Coding", "SDD", "TDD"]
categories: ["AI"]
---

「メールアドレスがなければエラーにする」という例で TDD を練習するなら、まず解析関数から始める。テストではヘッダーが `email,name`、次の行には名前だけがある最小限の CSV を渡す。エラーが返り、対象フィールドが `email`、行番号が2であることを検証する。テスト自体は実行でき、入力チェックが未実装のために失敗するのが狙いだ。

コンパイルに失敗したら、まずアサーションまで到達させる。そうしないとテストが通っても、新しい挙動を確かめたのか、単に関数の定義がそろったのか分からない。初回はメールアドレスがない行を識別するだけでよい。既存の正常なファイルのテストも一緒に通す。

重複メールと無効な列名にもテストがそろったら、検証を別の関数に切り出す価値があるか考える。毎回、何が原因で失敗したかを説明できてこそ、成功の表示に意味がある。

ちょっと待って。赤くなったのが今追加したテストだよ。

> カバー写真：[Toluaj / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Breadboard.jpg) · [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/)（縮小・圧縮）
