---
title: "MySQL の複雑なクエリを改善する。EXPLAIN からインデックスの再設計まで"
slug: "post-53"
date: 2025-11-26T10:30:00+08:00
draft: false
image: /images/post-53-cover.jpg
tags: ["MySQL", "インデックス最適化", "EXPLAIN"]
categories: ["データベース"]
description: "データ資産の検索 API を5秒から100ミリ秒台まで高速化した手順。"
---

## 応答に5秒かかる検索 API

データガバナンスサービスには、データアセットの検索ページがあり、テナント、データセットの種類、更新時間の範囲、キーワードなど、複数の条件でフィルタリングが可能です。基礎表は数百万行の`dataset`テーブルであり、さらに`owner`テーブルとのLEFT JOINを通じて、担当者の名前を取得します。初期段階では、1回のクエリに3〜5秒かかり、ELK内の遅いクエリログが表示されます。私はこの最適化作業を担当しており、目標はかなり抑えめに設定されています：ビジネスシンターズを変更せず、P95の処理時間を500ms以内に短縮することです。

## まず EXPLAIN を見る

先に実行計画を見てみましょう。`type=ALL`という全テーブルスキャンが行われており、さらに`Using filesort`も使用されています。数百万行を一度全てスキャンしてから、再び順序付けを行うため、5秒という時間はかなりかかります。

私のアプローチは4つの部分に分かれています：高頻度のフィルタリング条件に対して統合索引を作成し、WHEREとORDER BYを同じB+Treeで処理できるようにします。`LIKE '%关键词%'`のようなファイルマッチングはMySQLでは対応できませんので、ESに任せます。JOINは必要な部分だけを残し、動かされるテーブルには主キーを使用します。ページの深い分割はキャラクターレイトページネーションに変更します。

元のGORMのクエリは次のようになります：

```go
func SearchDatasets(db *gorm.DB, tenantID uint, typ string, from, to time.Time) ([]Dataset, error) {
    var list []Dataset
    err := db.Table("dataset d").
        Select("d.*, o.name as owner_name").
        Joins("LEFT JOIN owner o ON o.id = d.owner_id").
        Where("d.tenant_id = ? AND d.type = ? AND d.updated_at BETWEEN ? AND ?",
            tenantID, typ, from, to).
        Order("d.updated_at DESC").
        Limit(20).Find(&list).Error
    return list, err
}
```

EXPLAINの結果（簡略化）：

```
id  table  type   key    rows    Extra
1   d      ALL    NULL   820000  Using where; Using filesort
1   o      eq_ref PRIMARY 1
```

問題は明らかです：データセットの全テーブルをスキャンし、さらにファイルソートを行います。さらに、連合索引も追加します：

```sql
ALTER TABLE dataset
ADD INDEX idx_tenant_type_updated (tenant_id, type, updated_at);
```

最適化後のGORMでは、このインデックスを使用します：

```go
err := db.Table("dataset d FORCE INDEX (idx_tenant_type_updated)").
    Select("d.id, d.title, d.type, d.updated_at, d.owner_id, o.name as owner_name").
    Joins("LEFT JOIN owner o ON o.id = d.owner_id").
    Where("d.tenant_id = ? AND d.type = ? AND d.updated_at >= ? AND d.updated_at < ?",
        tenantID, typ, from, to).
    Order("d.updated_at DESC").
    Limit(20).Find(&list).Error
```

ここでのFORCE INDEXは意図的に設定されています。統計情報が正確でない場合、オプティマイザーが間違ったインデックスを選択することがあります。そのため、直接指定して、推測を防ぎます。

EXPLAIN は以下のように変わります：

```
id  table  type   key                       rows   Extra
1   d      range  idx_tenant_type_updated   1200   Using index condition
1   o      eq_ref PRIMARY                   1
```

行数は820,000から1200に減少し、filesortもなくなった。

## 六つの落とし穴

最初に認識しなければならないのは、最も左側のプレフィックスです。連合インデックス（tenant_id, type, updated_at）は、必ずtenant_idが先頭になる必要があります。もし業務においてtypeが別途検索される場合、tenant_idは必ずしも送信されるとは限りません。そのような場合は、新たに（type, updated_at）というインデックスを作成する必要があります。単一のインデックスですべてのクエリを処理できるとは思わない方が良いでしょう。

第二に、範囲の列は最後に配置されます。updated_atにBETWEENや>=を使用した場合、その後のインデックス列はもはや位置決めに使用できなくなります。しかし、排序はここまで続くので、ORDER BYの方向はインデックスと一致している必要があります。

第三に、`LIKE '%xxx%'`の処理はB+Treeでは不可能です。これについては議論の余地がありません。タイトルと要約をESに同期することで、MySQLは構造化されたフィルタリングのみを行うことができます。異機種のインデックスを使うことは重要ですが、実際には二つのエンジニアがそれぞれ得意とする分野を分担することを意味します。

第四に、`SELECT *`は避けてください。PDF解析で得られる大きなコンテンツフィールドは、別のテーブルやオブジェクトストレージに分離して保存します。リストクエリでは必要な列のみを取り出すことができ、テーブルへのアクセスコストも大幅に削減できます。

第五に、インデックスは多ければ多いほど良いわけではありません。データセットの書き込み頻度が高い場合、インデックスを追加するたびに、書き込みの負荷が増大します。私たちは5つ以下に抑え、定期的に`pt-duplicate-key-checker`を使って冗長なインデックスを削除します。

第六は、ページを深くスクロールすることです。`LIMIT 100000, 20`という設定では、最初の10万行をちゃんとスクロールした後で、そのデータは捨てられます。これに代わり、前のページの最後の行の`updated_at < ?`に基づいたスクロールを行うようにすると、より深くスクロールしても、コストは増えません。

## 本番投入の前後で実行計画を読む {#后来}

振り返ってみると、EXPLAINは基本的なスキルです。特に、`type`、`key`、`rows`、`Extra`という4つの列に注意を払う必要があります。インデックスの設計は、実際のWHEREやORDER BYに合わせて行うべきであり、単に感覚に頼って各フィールドに何度もインデックスを付けるのではないでしょう。模糊検索はESに任せ、MySQLは自分が最も得意とする構造化クエリに専念すべきです。この組み合わせは、データガバナンスサービスにおいて、日常的なデータ資産の検索に安定して対応しています。

> カバー写真：[David W. Siu / Flickr](https://www.flickr.com/photos/7400937@N07/5101688010) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
