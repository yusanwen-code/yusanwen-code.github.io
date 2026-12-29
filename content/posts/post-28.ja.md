---
title: "MySQL と StarRocks を併用するデータウェアハウスの接続設定"
slug: "post-28"
date: 2024-11-01T10:30:00+08:00
draft: false
image: /images/post-28-cover.jpg
tags: ["StarRocks", "MySQL", "データウェアハウス"]
categories: ["データ"]
description: "取引処理用 MySQL と分析用 StarRocks の役割分担とデータ同期。"
---

## 性質の異なる二つの負荷を一つの DB で処理する限界

データガバナンスサービスは、二種類のデータアクセスをサポートしています。一つはオンラインでの取引です：ファイルのアップロード、メタデータのCRUD操作、品質規則の設定、タスクの状態の管理などで、低遅延と強力なトランザクションが求められます。これはMySQLの得意分野です。もう一つは分析クエリです：機関ごとの論文の数の集計、年別の発表傾向の集約、品質規則に基づく大規模なスキャン、千万から億単位の行の集約などです。MySQLでは、これらの処理に数十秒もかかる場合があります。

私たちの解決策は、StarRocksを導入して分析型のデータベースを構築することです。MySQLは引き続き権威ある取引データを保存し、複数のデータソースアーキテクチャを形成します。回答すべきは3つの問題です：コード内でどのようにクエリを明確にルーティングするか、データをMySQLからStarRocksにどのように同期するか、設定をどのように一元管理するかです。

## 二つの DB の役割分担

- MySQL：すべてのオンライン読み書き処理が可能です。GORMへのアクセスも可能で、データベースとテーブルの構造は、マイグレーションによってバージョン管理されます。
- StarRocks：オンライン分析のみに対応しており、表モデルは分析のシナリオに基づいて設計されています（主キーモデルは詳細情報を、集約モデルは要約情報を表します）。アプリケーション側では、標準の`database/sql`とMySQLドライバーを使用しています。StarRocksのプロトコルはMySQLと互換性があります。
- 同期処理：SeaTunnelはMySQLからStarRocksへのバッチ同期を行い、updated_atに基づいて増分同期を行います。リアルタイム性が要求されるテーブル（例えば品質結果など）はCanalを利用してbinlogを配信し、StarRocksに書き込みます。
- 設定管理：各環境のデータソースの接続情報は設定センターに配置され、起動時に `*gorm.DB` と `*sql.DB` という2つのシングルオブジェクトが作成されます。DAOは、その役割に応じて、これらのうちの一方に明示的に依存します。

意図的に選択された点があります：動的データソースの分割（メソッド名の接頭辞に基づいて自動的にデータベースを選択する）という魔法は使われていません。各DAOは、どのデータベースを使用するかを明確に宣言しています。コードは少し読みにくいかもしれませんが、予測可能です。

## データソースを明示的に注入する

データソースの初期化：

```go
func NewMySQL(cfg Config) (*gorm.DB, error) {
    dsn := fmt.Sprintf("%s:%s@tcp(%s)/%s?charset=utf8mb4&parseTime=true&loc=Local",
        cfg.MySQL.User, cfg.MySQL.Password, cfg.MySQL.Addr, cfg.MySQL.DB)
    db, err := gorm.Open(mysql.Open(dsn), &gorm.Config{})
    if err != nil {
        return nil, err
    }
    sqlDB, _ := db.DB()
    sqlDB.SetMaxOpenConns(100)
    sqlDB.SetMaxIdleConns(20)
    return db, nil
}

func NewStarRocks(cfg Config) (*sql.DB, error) {
    dsn := fmt.Sprintf("%s:%s@tcp(%s)/%s?charset=utf8mb4&parseTime=true",
        cfg.StarRocks.User, cfg.StarRocks.Password,
        cfg.StarRocks.Addr, cfg.StarRocks.DB)
    db, err := sql.Open("mysql", dsn)
    if err != nil {
        return nil, err
    }
    db.SetMaxOpenConns(50)
    return db, nil
}
```

分析の際は、直接 `*sql.DB`を使用します：

```go
type PaperStatDAO struct {
    sr *sql.DB
}

func (d *PaperStatDAO) YearTrend(ctx context.Context, tenantID int64) ([]YearCount, error) {
    rows, err := d.sr.QueryContext(ctx, `
        SELECT publish_year, COUNT(*) AS cnt
        FROM dwd_paper
        WHERE tenant_id = ? AND publish_year IS NOT NULL
        GROUP BY publish_year
        ORDER BY publish_year`, tenantID)
    if err != nil {
        return nil, err
    }
    defer rows.Close()

    var out []YearCount
    for rows.Next() {
        var y int
        var c int64
        if err := rows.Scan(&y, &c); err != nil {
            return nil, err
        }
        out = append(out, YearCount{Year: y, Count: c})
    }
    return out, nil
}
```

SeaTunnelの同期タスクセグメント（HOCON設定）：

```hocon
source {
  MySQL-CDC {
    base-url = "jdbc:mysql://mysql:3306/dataservice"
    table-names = ["dataservice.file_objects", "dataservice.paper_meta"]
    username = "seatunnel"
    password = "${mysql_password}"
  }
}
sink {
  StarRocks {
    node-urls = ["starrocks-fe:8030"]
    base-url = "jdbc:mysql://starrocks-fe:9030"
    database = "dwh"
    table = "dwd_paper"
    username = "root"
    password = "${sr_password}"
  }
}
```

## 起きやすい障害

- StarRocksでは、高頻度の点検や単行更新を行わないでください。StarRocksはバッチ処理向けのエンジンであり、高並行での小規模なクエリのパフォーマンスはMySQLに比べて劣ります。また、主キーモデルにおける更新も非同期で行われるため、トランザクション処理には適していません。これら2種類の負荷は厳密に分離されるべきです。
- 同期化には遅延があり、秒単位から分単位まで様々です。製品や運営側は、「StarRocksのデータはリアルタイムではない」ということを理解しておく必要があります。分析ページには「データはX分前に更新されます」と表示するべきです。
- StarRocksはMySQLのプロトコルと互換性がありますが、SQLの方言に違いがあります。外鍵のサポートがない点、一部の関数が異なる点、DDLの構文も異なります。GORMのAutoMigrate機能はStarRocksでは直接使用できず、テーブルを作成するためのステートメントは別途管理されます。
- 複数のデータソースを扱う際に最も起こりやすい問題は、「StarRocks内でデータを検索する」、または「分析用のSQLをMySQLに書き込む」ことです。コードレビューでは、DAOがどのDBに注入されているかを重点的に確認します。また、StarRocksのアカウントを読み取り専用に設定し、誤って書き込んでもアクセスできないようにします。
- SeaTunnelのMySQL-CDCには、binlogのフォーマットがROWであることが必要です。また、アカウントにはREPLICATION権限も必要です。これらの点については、事前にDBAと相談しておく必要があります。

## 分析クエリを追加する {#后来}

取引の書き込みは引き続きMySQLを使用し、分析データはStarRocksに同期されます。同期の遅延に注意が必要です。後からレポートのクエリを追加する必要があったので、StarRocksの対応するDAOにメソッドを追加しました。取引側のクエリは変更する必要がありません。

> カバー写真：[U.S. Army Corps of Engineers Savannah District / Flickr](https://www.flickr.com/photos/45417428@N05/9296682182) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
