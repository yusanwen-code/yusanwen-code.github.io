---
title: "データセット管理で GaussDB と MongoDB をどう使い分けるか"
slug: "post-45"
date: 2025-07-24T10:30:00+08:00
draft: false
image: /images/post-45-cover.jpg
tags: ["GaussDB", "MongoDB", "技術選定"]
categories: ["データベース"]
description: "構造化メタデータは GaussDB、半構造化文書は MongoDB に保存する。"
---

## すべて MySQL に入れて起きた二つの問題

データセット管理サービスでは、管理すべきものが非常に多いです。一方にはデータセットそのものがあり、属性は整然しています：所属チーム、可視性、バージョン番号、ファイルサイズ、作成日、請求項目など、すべてが構造化されています。もう一方には、データセットに付随する文書の解析結果があり、これは高度に半構造化されています：異なる出所から抽出されたPDFのフィールドは様々で、DOIが付いているものもあれば、基金プロジェクトが付いているものもあり、表形式のデータが含まれているものもあります。そのため、スキーマは全く統一されていません。

最初は、省エネを考えて、すべてをMySQLに収めていました。解析結果はJSON形式で列に格納されていました。しかし、2つの問題が発生しました：JSONフィールドを使ったクエリでは、テーブル全体をスキャンするか、または列にインデックスを作成する必要があり、書き込みが非常に面倒でした。また、解析タスクでは、複雑な構造を持つフィールド（例えば、あるチャンクのエンバイディング状態など）を返す際に、行ロックの競合が明らかになりました。

そこで、私が主導して一つのストレージ選定を行いました。

## 二種類のデータを二つの DB に分ける

原則というのは、単純に一言で言えば：適切なデータベースを、適切なことをするために使うことです。

GaussDB（Huawei系対応のPostgreSQL互換性のあるリレーショナルデータベース。顧客側には信創の要求があります）では、核心的なメタデータを保存しています：データセット、バージョン、ファイル、タスク、チームのクォータ、請求のログ。この部分は強い一貫性が求められ、複雑なJOIN処理が必要です。リレーショナルデータベースは正確に構成されています。

MongoDBにおけるドキュメントの解析結果と中間状態：元のテキストのスライシング、チャンクメタデータ、抽出されたエンティティやトリプル、ベクトル化処理の進捗状況などです。スキーマが多様で、書き込みが多く、読み取りが少ないという特徴があり、ドキュメントモデルは自然に適合しています。

ベクトル自体はこれら2つのデータベースには登録されず、専用のベクトルデータベース（Milvus系）を使用します。MongoDBでは、チャンクをベクトルIDへのマッピングにのみ保存します。

## 外部キーとドキュメントの埋め込み

GORMはGaussDBに接続する際、PostgreSQLドライバを使用しています。DSNとPGはほぼ一致しています。

```go
import "gorm.io/driver/postgres"

dsn := "host=gaussdb.internal user=dataset password=*** port=5432 " +
       "dbname=dataset sslmode=disable TimeZone=Asia/Shanghai"
db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{
    Logger: logger.Default.LogMode(logger.Warn),
})
```

コアメタデータモデルでは、外キーとユニークインデックスの構造が厳格に保たれています：

```go
type Dataset struct {
    ID          int64     `gorm:"primaryKey;autoIncrement:false"` // Snowflake
    TeamID      int64     `gorm:"not null;index:idx_team"`
    Name        string    `gorm:"size:128;not null"`
    Visibility  string    `gorm:"size:16;not null"` // private/team/public
    CurrentVer  int       `gorm:"not null;default:1"`
    Status      string    `gorm:"size:16;not null"`
    CreatedAt   time.Time
    UpdatedAt   time.Time
}

type DatasetVersion struct {
    ID        int64  `gorm:"primaryKey;autoIncrement:false"`
    DatasetID int64  `gorm:"uniqueIndex:idx_ds_ver"`
    Version   int    `gorm:"uniqueIndex:idx_ds_ver"`
    Manifest  string `gorm:"type:jsonb"` // 文件清单
    Comment   string `gorm:"size:512"`
}
```

新しいデータセットやバージョンの作成は一連の処理であり、「データセットはあるがバージョンがない」という状態は発生しないようにします。

```go
err := db.Transaction(func(tx *gorm.DB) error {
    if err := tx.Create(&ds).Error; err != nil { return err }
    ver := DatasetVersion{DatasetID: ds.ID, Version: 1, Manifest: manifest}
    return tx.Create(&ver).Error
})
```

MongoDB側では公式のドライバーを使用し、ドキュメント構造は「一つのソースドキュメント、一つのドキュメント」という形式で整理されています。

```go
type ParsedDoc struct {
    ID         primitive.ObjectID `bson:"_id,omitempty"`
    DatasetID  int64              `bson:"dataset_id"`
    FileKey    string             `bson:"file_key"`
    Chunks     []Chunk            `bson:"chunks"`
    Entities   []EntitySnapshot   `bson:"entities,omitempty"`
    Extras     bson.M             `bson:"extras,omitempty"` // 来源相关的杂项字段
    ParseState string             `bson:"parse_state"`
    UpdatedAt  time.Time          `bson:"updated_at"`
}

type Chunk struct {
    Ordinal int    `bson:"ordinal"`
    Text    string `bson:"text"`
    VecID   string `bson:"vec_id,omitempty"`
    Status  string `bson:"status"` // pending/vectorized/failed
}
```

あるチャンクのベクトル化された状態を更新する際には、全文をリロードする必要はありません。位置演算子を使用して行います：

```go
filter := bson.M{
    "_id":            docID,
    "chunks.ordinal": ord,
}
update := bson.M{
    "$set": bson.M{
        "chunks.$.status": "vectorized",
        "chunks.$.vec_id": vecID,
        "updated_at":      time.Now(),
    },
}
_, err := coll.UpdateOne(ctx, filter, update)
```

## トランザクションと三つの注意点

トランザクションは、私たちが最初に明確にしなければならない点です。MongoDB 4.0以降では、複数のドキュメントに対するトランザクションがサポートされていますが、その性能への影響は大きいです。データベース間の一貫性については、強制的な一貫性を確保していません。GaussDBにおける「データセットのバージョン」は権威ある状態であり、MongoDBにおける解析の進行度は単なる付随的な状態に過ぎません。Mongoの書き込みエラーはTemporal Workerによって再試行され、最終的には一貫性が保たれれば十分です。そのために分散型トランザクションを導入する必要はありません。

最初の問題は、GaussDBのPGの互換性です。ほとんどの構文はPG14と一致していますが、一部の拡張機能（例えば`pg_trgm`）は、ユーザーの環境には必ずしもインストールされているとは限りません。本来は、データセット名に対してファイルタグ付きの検索を行い、trigramインデックスを使用しようと思っていましたが、最終的には検索フィールドをESに同期し、データベースでは精密なフィルタリングを行うことにしました。

二つ目の問題は、MongoDBのドキュメントの膨張です。Chunks配列はずっと追加されていき、単一のドキュメントのサイズが16MBの上限に近づいています。その後、Chunksを独立した集合`doc_chunks`に分割し、`doc_id`を使って関連付けることにしました。これにより、クエリ処理や並行処理がよりスムーズになりました。ネストされたドキュメントは使いやすいですが、無限に成長する配列には注意が必要です。

第三の問題は、接続ポールにあります。Hertzサービスは同時に2つのデータベースに接続しています。初期段階では、Mongoのポールのスペースが広すぎて、接続数が上限に達していました。Mongoの`maxPoolSize`を100に設定し、GaussDB側ではGORMの`SetMaxIdleConns/SetMaxOpenConns`を使って制御し、さらにKubeSphereのリソース制限を考慮して、安定した状態にする必要があります。

## 最終的な保存先の分担 {#后来}

振り返ってみると、これら2つのデータベースは、このサービス内でそれぞれ異なる機能を担っています。強い一貫性や重要なトランザクション、レポート生成に必要なコアなメタデータはGaussDBに割り当てられ、スキーマが多様で、書き込みが多く、読み取りが少なく、複雑なネスト構造を持つ解析のための中間ステージはMongoDBに割り当てられています。選択の基準は、どのデータベースがより進化しているかではなく、データをアクセスパターンに応じて分類し、各種データを最も適したストレージに配置することです。

> カバー写真：[Laenulfean / Flickr](https://www.flickr.com/photos/60359963@N00/5943132296) · [CC BY-SA 2.0](https://creativecommons.org/licenses/by-sa/2.0/)
