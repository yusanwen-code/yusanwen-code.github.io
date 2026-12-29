---
title: "1ページの仕様書を書く。CSV からの連絡先インポートを例に"
slug: "sdd-csv-spec"
date: 2026-09-06T10:00:00+08:00
draft: false
image: /images/sdd-csv-spec-photo.jpg
tags: ["Vibe Coding", "SDD", "TDD"]
categories: ["AI"]
---

要件は「連絡先を一括で取り込めるようにする」の一行だけ。これでは二人に頼めば別のものができても不思議はない。メールアドレスが重複したら上書きか、エラーか。一行でも間違っていたら残りを登録するか。実装者に任せておくと、ループの書き方で偶然決まってしまう。

この連載では架空のインポート機能を使う。まずは検証しやすい仕様を決める。ファイルの列は `email,name` の二つ。無効な行が一つでもあれば全件を拒否し、メールアドレスの重複も無効とする。プレビューではエラー行と理由だけを返し、確認後に初めて DB に書き込む。画面構成、DB の選定、非同期処理は実装段階で決める。

私はルールの隣に受け入れ例を書く。3行目のメールアドレスが空ならエラーは3行目を指し、既存の連絡先の件数は変わらない。2行とも有効ならプレビューの取り込み予定数は2件になる。これなら仕様を確認する人が先にコードを読む必要はない。仕様、計画、タスクの関係は [GitHub Spec Kit](https://github.github.com/spec-kit/quickstart) が参考になる。

「CSV を取り込んで」と頼んだだけなのに、ついでに通販サイトまでできていた。

> カバー写真：[Michael Holley / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Copyright_Card_Catalog_Drawer.jpg) · [著者がパブリックドメインとして公開](https://commons.wikimedia.org/wiki/Template:PD-self)（縮小・圧縮）
