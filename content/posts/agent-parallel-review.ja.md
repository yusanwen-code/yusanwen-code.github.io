---
title: "並行開発を始める前に、担当するファイルを決める"
slug: "agent-parallel-review"
date: 2026-11-01T10:00:00+08:00
draft: false
image: /images/agent-parallel-review-photo.jpg
tags: ["Vibe Coding", "SDD", "TDD"]
categories: ["AI"]
---

CSV プレビューの API が決まったら、バックエンドと画面を別々のタスクに分けられる。どちらも同じレスポンス例を読む。API クライアントの生成と共通の型の変更は片方だけに任せる。両ブランチで同じ生成ファイルを書き換えずに済む。

API が決まっていなければ、まず両方に読み取り専用で調査してもらう。一方は既存のアップロード API がどうエラーを返すかを調べ、もう一方は画面で再利用できるエラー一覧を探す。結果がそろったら API の仕様を決める。これなら互いの作業を上書きしない。

マージ後に実際のリクエストを一度通そう。個々のブランチでテストが通っても、それぞれが想定した入力で動いたことしか分からない。画面から本物のバックエンドにファイルを送って初めて、行番号、文字コード、エラー表示が正しくつながるか確認できる。

二つのエージェントはどちらも速かった。どちらも同じファイルを選んでいた。

> カバー写真：[Lisamarie Babik / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Pair_programming_1.jpg) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)（縮小・圧縮）
