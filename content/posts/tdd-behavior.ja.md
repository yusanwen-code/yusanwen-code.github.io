---
title: "Go のテストでは何を検証するべきか"
slug: "tdd-behavior"
date: 2026-09-27T10:00:00+08:00
draft: false
image: /images/tdd-behavior-photo.jpg
tags: ["Vibe Coding", "SDD", "TDD"]
categories: ["AI"]
---

取り込みに失敗したとき DB に書き込まれないことを調べるなら、サービスに一時 DB を渡す。不正な行を含むファイルを処理させて連絡先テーブルを調べる。該当行のエラーが返り、テスト前に追加した一件だけが残ることを期待する。

リポジトリをモックにして `Begin`、`Insert`、`Rollback` の呼び出し順を検証する方法もある。これで実装が通った経路は分かる。ただし次の版でトランザクション開始前に入力検証を済ませるようにすると、業務上の結果が同じでもテストを書き直すことになる。

「DB に何が残るか」はサービスのテストに、「ファイルの何行目が不正か」は解析器のテストに置く。同じリクエストで通知を二度送ってはいけないなど、呼び出し回数そのものが外部の動作に影響するときだけ、回数を個別に検証する。

> カバー写真：[Zeroping / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Multimeter_probes_on_breadboard.jpg) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)（縮小・圧縮）
