---
title: "途中で要件が変わったら、どのファイルから直すか"
slug: "sdd-change-midway"
date: 2026-11-15T10:00:00+08:00
draft: false
image: /images/sdd-change-midway-photo.jpg
tags: ["Vibe Coding", "SDD", "TDD"]
categories: ["AI"]
---

元の規則は「一行でも不正なら全件拒否」だった。今度は正しい行をすべて取り込みたいという。まず新しい受け入れ例を書く。3行のうち2行が正しく1行が不正なら、確認後に追加されるのは2件だけで、残りの1行が取り込まれなかったことを明示する。

旧ルールをたどって影響範囲を調べる。確認ボタンはエラーがないときだけ表示していた。API は成功か失敗しか返さないかもしれない。トランザクションのテストは不正な行があると追加件数がゼロになる前提だ。三か所を一緒に直す。旧動作も残すなら、先に両モードのテストを用意し、既定の挙動が変わらないようにする。

最後に仕様書に「全件拒否」が残っていないか探す。変更が小さければ該当箇所を書き換えるだけでよい。互換性が必要なら新ルールの適用条件と旧クライアントの動作も書く。

> カバー写真：[無聊龍 / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Sticky_notes_at_Hong_Kong_Strategy_Salon.jpg) · [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)（縮小・圧縮）
