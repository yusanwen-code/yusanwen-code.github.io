---
title: "確認ボタンを2回押した場合のテストをどう書くか"
slug: "tdd-import-retry"
date: 2026-11-08T10:00:00+08:00
draft: false
image: /images/tdd-import-retry-photo.jpg
tags: ["Vibe Coding", "SDD", "TDD"]
categories: ["AI"]
---

取り込みを確定してもブラウザーに応答が届かず、ユーザーがもう一度押すことがある。まずは同じリクエスト ID で二度続けて確定する。連絡先は一回分だけ増え、二度目には最初と同じ結果が返ることを確かめる。

次は二つのリクエストで同時に確定する。両方の送信を待ってから同期点を解放し、書き込みに進ませる。最後に DB に重複行がないことを確かめる。アプリ内で存在確認してから書き込むまでには時間差がある。この条件を守るには DB の一意制約や適切なトランザクション境界の方が向いている。

エラーも試す。同じリクエスト ID で別のファイルを送ったら競合を返す。古い結果を返してしまうと、新しいファイルが取り込まれたと呼び出し元が誤解するかもしれない。

> カバー写真：[Innab / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:RubberStamp_blank.jpg) · [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/)（縮小・圧縮）
