---
title: "まずは使い捨てられる試作品を作る"
slug: "vibe-spike"
date: 2026-10-18T10:00:00+08:00
draft: false
image: /images/vibe-spike-photo.jpg
tags: ["Vibe Coding", "SDD", "TDD"]
categories: ["AI"]
---

取り込みのプレビューで表全体を見せるか、エラーだけ並べるか迷っているなら、仕様書でレイアウトを説明するより、数十行でローカルの画面を作る方が早い。5行のうち2行にエラーがある固定サンプルを使い、元の表の2行を見つけるまでに何度ページをめくるか観察する。

私はこの段階の試作品を一時ブランチに置く。DB にはつながず、アップロードされたファイルを外部サービスにも送らない。確かめたいのは行ごとにエラーを示すと役立つか、確定できない理由がひと目で分かるか、という画面の問題だ。

試作品を見て決めたことを仕様書に戻す。例えば「エラー一覧には元の行番号を表示し、原因を記した結果をダウンロードできる」。正式な実装ではこの挙動を受け入れテストにする。試作品は画面の画像やサンプルを残せば十分だ。

> カバー写真：[Nick Ames / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Tin_Electronics_Lab_%28open%29.jpg) · [CC BY-SA 2.0](https://creativecommons.org/licenses/by-sa/2.0/)（縮小・圧縮）
