---
title: "コーディング支援 AI にリポジトリの何を伝えるか"
slug: "agent-repo-context"
date: 2026-10-25T10:00:00+08:00
draft: false
image: /images/agent-repo-context-photo.jpg
tags: ["Vibe Coding", "SDD", "TDD"]
categories: ["AI"]
---

インポート機能を直してもらう前に、リポジトリの説明に三つ書いておく。バックエンドのテストをどのディレクトリから実行するか、API の型を何から生成するか、画面のサンプルデータはどこか。実在するパスを書き、コマンドも自分で一度実行する。リポジトリが変わるとすぐに古くなる情報だからだ。

メールアドレスの重複判定、プレビュー時に DB に書き込まない理由、確認を受け付ける API は機能の仕様書に残す。リポジトリ共通の説明は毎回使う情報に絞る。そうすれば次にエクスポートを直すとき、インポートのルールまで読み直さずに済む。

依頼時には既存の実装を二、三例示し、最も近い呼び出し経路を探して、どこを再利用するつもりか説明してもらう。その短い説明だけで、要件とコードがかみ合っているかが分かる。

> カバー写真：[JESHOOTS.COM / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:White_work_table_with_notes%2C_smartphone_and_laptop_%28Unsplash%29.jpg) · [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)（縮小・圧縮）
