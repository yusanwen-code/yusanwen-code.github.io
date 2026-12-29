---
title: "フロントエンドとバックエンドの並行開発ではエラー形式を先に決める"
slug: "sdd-api-contract"
date: 2026-10-11T10:00:00+08:00
draft: false
image: /images/sdd-api-contract-photo.jpg
tags: ["Vibe Coding", "SDD", "TDD"]
categories: ["AI"]
---

インポートのプレビューには、単独で意味が通じるエラー応答が要る。例えば `{"errors":[{"row":3,"field":"email","code":"required"}]}` だ。画面は `code` から表示文を選び、`row` で行を特定する。API 側でログや例外の文言が変わっても問題の場所は分かる。

この応答を共通のサンプルにする。Go 側では不正な CSV を実際のハンドラーに渡し、主要なフィールドと型を確認する。フロントエンドは同じサンプルを表示し、3行目のエラーが出るかを調べる。別々にモックを作ると、同名のフィールドに違う型を使っていても気づきにくい。

フィールドがない場合も決めておく。例えばファイルの文字コードを解釈できなければ `row` を省略し、画面にはファイル全体のエラーとして表示する。二種類とも試しておけば、初めて接続するときに慌てて相談せずに済む。

> カバー写真：[Kbh3rd / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Ethernet_Patch_Panel_20171121_130458.jpg) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)（縮小・圧縮）
