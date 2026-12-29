---
title: "変更の規模に合わせて開発手順を選ぶ"
slug: "vibe-sdd-tdd-retro"
date: 2026-11-29T10:00:00+08:00
draft: false
image: /images/vibe-sdd-tdd-retro-photo.jpg
tags: ["Vibe Coding", "SDD", "TDD"]
categories: ["AI"]
---

空のメールアドレスの行番号を直すだけなら、再現テスト一つと修正一か所で済むかもしれない。取り込み API 全体を入れ替えるなら、先に仕様を書き、双方に API の取り決めを共有し、層をまたぐ受け入れ例を用意する価値がある。間違えたときにどこまでやり直すかで、手順の重さを決められる。

架空の CSV の例を振り返ると、仕様で全件か一部かを決め、TDD で行番号と重複判定を固定し、API 契約の検証で画面とバックエンドの認識が合うかを確かめた。三つとも後から見直せる証拠が残る。どのツールに保存するかは大きな問題ではない。

次は「今回はどこを誤解しやすいか」から考えたい。業務ルールなら先に例を書く。既存の挙動が壊れそうなら、まずテストで失敗を再現する。画面のイメージが定まらないなら、使い捨てられる試作品を作る。

> カバー写真：[Shixart1985（Nenad Stojković） / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Person_writes_notes_in_a_notebook_while_sitting_at_a_table.jpg) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)（縮小・圧縮）
