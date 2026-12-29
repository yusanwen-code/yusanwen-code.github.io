---
title: "OpenAlex の学術データを差分同期し、重複を取り除く"
slug: "post-29"
date: 2024-11-16T10:30:00+08:00
draft: false
image: /images/post-29-cover.jpg
tags: ["OpenAlex", "データ同期", "重複排除"]
categories: ["データ"]
description: "カーソルで差分を取得し、OpenAlex ID で重複を除く。"
---

## 2億5千万件の Works を毎回取得するのは難しい

データガバナンスプラットフォーム内で、OpenAlexの学術データ（Works、著者、機関など）をローカルのMySQLに同期させ、その後StarRocksの外部テーブルを通じて多次元分析を行います。OpenAlexの全Worksの数は2.5億件以上あり、毎回全データを取得する際には、時間がかかりすぎる上、また他のシステムのトラフィックにも影響を与えます。

ですから、要求は非常に明確です：増量リトリーブを行い、かつ、繰り返し実行される際に汚れたデータが残らないようにする必要があります。

## カーソルと状態テーブル、自然キー

計画を分解すると、三つの要素があります。

第一に、増量処理はカーソルによるページングと日付のフィルタリングによって行われます。OpenAlexは`filter=from_publication_date`および`cursor`によるカーソルによるページングをサポートしており、増量処理に非常に適しています。つまり、前回記録したカーソルから次に進むことができ、最初からページをめくる必要はありません。

第二に、断点は `sync_state` テーブルに依存しています。各エンティティには最後のワーナー、最終的な同期日、および更新時刻が記録されており、タスクが中断された後も引き続き実行されます。

第三に、OpenAlex自身のIDを使用して重複を排除します。各記録にはグローバルな一意IDが付けられています（`W123456`のような形式）。このIDを直接ビジネス用の主キーとして使用し、衝突が発生した場合は更新するだけで、新たにデータを挿入することはありません。

同期タスクは Temporal Worker 上で実行され、ページが失敗した場合は自動的に再試行されます。全体のプロセスは可視化され、回復可能です。

## リクエストは GET 一つ

リクエストのエンクロージャは非常に薄く、`mailto`を含んでいます。なぜそうなのかについては、後ほど説明します。

```go
type OpenAlexClient struct {
    baseURL string
    email   string // 加入 polite pool
    client  *http.Client
}

type WorksResponse struct {
    Meta struct {
        Count      int    `json:"count"`
        NextCursor string `json:"next_cursor"`
    } `json:"meta"`
    Results []Work `json:"results"`
}

func (c *OpenAlexClient) FetchWorksPage(ctx context.Context, cursor, fromDate string) (*WorksResponse, error) {
    u := fmt.Sprintf("%s/works?filter=from_publication_date:%s&per_page=200&cursor=%s&mailto=%s",
        c.baseURL, fromDate, url.QueryEscape(cursor), c.email)

    req, err := http.NewRequestWithContext(ctx, "GET", u, nil)
    if err != nil {
        return nil, err
    }
    resp, err := c.client.Do(req)
    if err != nil {
        return nil, err
    }
    defer resp.Body.Close()

    var result WorksResponse
    if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
        return nil, err
    }
    return &result, nil
}
```

## 重複したら更新する

重複データの書き込みには、GORMの`OnConflict`句を使用します。`openalex_id`で衝突が発生した場合は、すべてのフィールドを更新します。

```go
func (r *WorkRepo) UpsertBatch(ctx context.Context, works []Work) error {
    if len(works) == 0 {
        return nil
    }
    return r.db.WithContext(ctx).
        Clauses(clause.OnConflict{
            Columns:   []clause.Column{{Name: "openalex_id"}},
            UpdateAll: true,
        }).
        CreateInBatches(&works, 200).Error
}
```

## ページ取得、保存、カーソル記録を繰り返す

同期主ループから状態テーブルを読み取り、ページごとにデータを取得してデータベースに保存します。最後に読み取りポイントを更新します：

```go
func (s *Syncer) SyncWorks(ctx context.Context) error {
    state, _ := s.stateRepo.Get(ctx, "works")
    cursor := state.Cursor
    if cursor == "" {
        cursor = "*"
    }

    for {
        page, err := s.client.FetchWorksPage(ctx, cursor, state.LastDate)
        if err != nil {
            return err // Temporal 会重试
        }
        if err := s.workRepo.UpsertBatch(ctx, page.Results); err != nil {
            return err
        }
        if page.Meta.NextCursor == "" {
            break
        }
        cursor = page.Meta.NextCursor
        _ = s.stateRepo.UpdateCursor(ctx, "works", cursor)
    }
    return nil
}
```

## 四つの落とし穴

カーソルは永続的に有効であるわけではありません。長期間経過した後に同じカーソルを使ってリクエストを送ると、エラーが発生する可能性があります。私たちの方法では、各同期処理が完了した後に確認を行います。もしカーソルが期限切れになっている場合は、日付順に最近の7日間のデータを再取得し、Upsertを利用して重複データを排除します。

ページごとの最大値は200です。最初は100に設定されていましたが、ページをめくる回数が倍になりました。200に設定すると、全体の処理時間が明らかに短縮されます。ただし、その代わりに、1回の応答のサイズが大きくなり、HTTPクライアントのオーバーロードも適切に設定する必要があります。

レート制限と「礼儀正しい」という点は直接関連しています。リクエストに`mailto`パラメータを付けることで、Politic Poolに入ることができます。レート制限の範囲は明らかに緩やかです：パラメータを付けない場合、約10回のリクエスト/秒で429エラーが発生する可能性がありますが、パラメータを付けると、20回以上のリクエスト/秒に達することができます。一行のパラメータを付けることは、無理に付けない理由はありません。

MySQLの処理が終わった後、StarRocksにデータを送り込む必要があります。私たちはRoutine Loadを使ってBinlogをサブスクリプトし、二重の書き込みを防ぎます。たまにDDLの変更がRoutine Loadを一時停止させることがありますが、これは監視アラートによって対応するしかありません。そうでなければ、データが静かに途絶えてしまいます。

## 中断後の再開位置 {#后来}

この同期処理は数ヶ月にわたって行われており、重複や失われることはありませんでした。同期が中断された場合は、保存されているカーソルから引き続き処理が行われます。同じ記録に再び到達した場合は、OpenAlex IDを使って記録に書き込みます。再試行はTemporalが担当します。

> カバー写真：[BinaryApe / Flickr](https://www.flickr.com/photos/93001633@N00/4882162452) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
