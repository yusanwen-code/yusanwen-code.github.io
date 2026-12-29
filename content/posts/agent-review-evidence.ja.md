---
title: "AI が書いたコードのレビューは検証方法の確認から"
slug: "agent-review-evidence"
date: 2026-11-22T10:00:00+08:00
draft: false
image: /images/agent-review-evidence-photo.jpg
tags: ["Vibe Coding", "SDD", "TDD"]
categories: ["AI"]
---

インポート機能の変更を受け取ったら、まず何を確かめたかを見る。解析関数のテストを実行した、実際の API にファイルを送った、画面の確認ボタンを押した。この三つは得られる証拠が違う。「テスト成功」だけでは、どの層まで確かめたか分からない。

レビューでは業務ルールを一つ選んで追ってみる。不正なファイルをアップロードした後も、確認ボタンを押せるか。画面側の判定を見つけたら、バックエンドにリクエストが届いても規則どおり拒否するか確かめる。両方を見れば、画面を更新したときや UI を経由しなかったときの動作が分かる。

最後に、まだ確かめていない条件を記録する。例えば本番規模の CSV を試していなければ、件数と処理時間の確認を残課題にする。引き継いだ人はそのまま実験に取りかかれる。

エージェントは「テスト成功」と書いた。レビュアーは diff を開いた。

> カバー写真：[Vajrapani666 / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Pair_Programming_3.jpg) · [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/)（縮小・圧縮）
