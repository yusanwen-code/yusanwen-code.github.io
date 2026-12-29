---
title: "ユーザー行動の非同期送信に Go のチャネルを使って分かったこと"
slug: "post-04"
date: 2023-10-23T10:30:00+08:00
draft: false
image: /images/post-04-cover.jpg
tags: ["channel", "goroutine", "非同期"]
categories: ["Go"]
description: "バッファ付きチャネルで行動ログを非同期送信し、バックプレッシャーと panic に対応する。"
---

## イベント記録でデータベースが飽和

以前私が担当していた経営データ分析プラットフォームでは、医師のウェブ端での行動データを収集する必要がありました。例えば、ページの滞在時間、機能のクリック、病歴の確認などです。最初は、埋め込みデータの送信を同期して行っていましたが、繁忙期にはデータベースの接続が不足することがありました。さらに厄介なことに、埋め込みデータの送信に失敗すると、主要なビジネスロジックの応答にも影響が出てしまいます。

業務側の要求は非常に明確です：埋め込みデータのリアルタイム性にはそれほど厳しい要求はなく、数分単位の遅延は許容できますが、主要なリンクは絶対に遅延してはいけません。

私は、バッファされたチャンネルを使用し、バックグラウンドワーカーを通じて非同期にデータを報告することを決定しました。

## 一つのチャネルと複数のワーカー

全体の構造は非常にシンプルです：HTTPハンドラーは埋め込みイベントをバッファリングチャネルに送り、すぐに200を返します。バックエンドでは、ワーカーグローリューンを起動してチャネルからデータを読み取り、一括でデータベースに書き込みます。必要なパラメータは2つあります：チャネルの容量とワーカーの数です。これは処理能力に応じて決まります。初期設定では、10000のバッファ容量と10個のワーカーを使用しています。

```go
type Event struct {
    UserID    int64
    Action    string
    Page      string
    Timestamp time.Time
    Extra     map[string]interface{}
}

type Reporter struct {
    ch     chan *Event
    db     *gorm.DB
    worker int
}

func NewReporter(db *gorm.DB, bufSize, worker int) *Reporter {
    r := &Reporter{
        ch:     make(chan *Event, bufSize),
        db:     db,
        worker: worker,
    }
    for i := 0; i < worker; i++ {
        go r.consume(i)
    }
    return r
}

func (r *Reporter) Report(e *Event) {
    select {
    case r.ch <- e:
    default:
        // channel 满了直接丢弃，避免阻塞主链路
        log.Printf("event dropped, channel full: %s", e.Action)
    }
}
```

重要なのは、`Report`メソッドで`select + default`を使用している点です。チャンネルが満員になった場合、イベントを直接破棄するのではなく、ブロッキングを行わないようにしています。埋め込みデータをいくつか失うことはビジネスに影響しませんが、主要なインターフェースが停止するのは大きな問題です。

ワーカーはバッチ処理で、100件以上が溜まったり、200ms以上のタイムラグが経過した場合に一度データベースを更新します。

```go
func (r *Reporter) consume(workerID int) {
    batch := make([]*Event, 0, 100)
    ticker := time.NewTicker(200 * time.Millisecond)
    defer ticker.Stop()

    flush := func() {
        if len(batch) == 0 {
            return
        }
        // 每个 worker 独立恢复 panic，避免一个崩溃全停
        defer func() {
            if rec := recover(); rec != nil {
                log.Printf("worker %d panic: %v", workerID, rec)
                batch = batch[:0]
            }
        }()
        if err := r.db.Table("user_event").Create(&batch).Error; err != nil {
            log.Printf("batch insert failed: %v", err)
        }
        batch = batch[:0]
    }

    for {
        select {
        case e := <-r.ch:
            batch = append(batch, e)
            if len(batch) >= 100 {
                flush()
            }
        case <-ticker.C:
            flush()
        }
    }
}
```

## 三つの落とし穴

最初の問題は、goroutineのpanicが原因でworkerが静かに停止してしまったことです。当初、recover処理をconsumerに追加していませんでした。空指標の問題が原因で、あるworkerが停止してしまいました。消費速度が低下しましたが、何の警告も出ませんでした。バッファが徐々に満たされると、すべてのイベントが破棄されました。現在、各workerのフラッシュ処理には独立したrecover処理が追加されており、さらに監視機能も追加されています：チャンネルの長さが容量の80％を超えた場合には警告が出ます。

二つ目の問題は、エレガントなクロージングです。サービスを再起動するとき、チャンネル内にはまだ処理されていないイベントが残っている可能性があります。そのまま終了すると、そのデータが失われてしまいます。私は`Close`メソッドを追加しました。まずチャンネルを閉じて、ワーカーが残りのデータを処理できるようにします。その後、`sync.WaitGroup`を使って、すべてのワーカーが終了するのを待ちます。最大で5秒間待ちます。

```go
func (r *Reporter) Close() {
    close(r.ch)
    done := make(chan struct{})
    go func() {
        r.wg.Wait()
        close(done)
    }()
    select {
    case <-done:
    case <-time.After(5 * time.Second):
        log.Println("reporter close timeout")
    }
}
```

ここに簡単に見落ちやすい詳細があります：チャンネルが閉じられた後でも、ワーカーは閉じられたチャンネルから残りのデータを読み取ることができます。データを読み終えると、ゼロ値のループに入ります。そのため、consumのfor文内では`e, ok := <-r.ch`という処理を行い、okがfalseの場合にのみ終了します。この詳細は初めて書いたときに見落としてしまいました。その結果、ワーカーはずっとゼロ値の状態に留まってしまいます。

第三に、バックプレッシャー戦略の選択があります。`default`を使用してデータを捨てるのが最も簡単なバックプレッシャー戦略です。実際には、チャンネルが満杯の時には、データをローカルファイルに書き込んだり、後から補完することができます。私たちの評価によると、埋め込みデータの一部を失うことに問題はないため、ファイルの補完は行わず、監視機能内で捨てられたデータの数を指標として表示しています。

## 本番でよく確認する指標 {#后来}

オンラインになった後、私たちはチャンネルの水位と捨てられるデータの数を監視に取り入れました。その後、私はこの方法を操作ログや通知の送信にも応用しました。バッチ処理や機能停止時の最終的な処理も引き続き保持しています。

> カバー写真：[conner395 / Flickr](https://www.flickr.com/photos/91779914@N00/4870254022) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
