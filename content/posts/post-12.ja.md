---
title: "決済明細の照合機能を設計する。多軸集計と差異の処理"
slug: "post-12"
date: 2024-02-25T10:30:00+08:00
draft: false
image: /images/post-12-cover.jpg
tags: ["照合", "明細", "データ集計"]
categories: ["決済"]
description: "決済明細を複数の軸で集計し、照合で見つかった差異を自動処理する。"
---

## いつかは必ず照合結果がずれる

私たちは微信、アリペート、銀聯など、いくつかのチャネルに接続しています。毎日数十万件の取引があり、チャネルのリトライングでは、データの紛失、再送信、金額の改ざんが発生する可能性があります。また、日を超えた清算もあり得ます。毎日エクスcelを使って目で比較するなんて、いずれ大きな問題が起こるでしょう。

ですから、私は対接モジュールの設計を主導しました。目標は三つあります：T+1で自動的にチャネル請求書を引き出し、多次元にデータを集約し比較し、差異を自動的に分類し、処理のための工事を生成することです。

## ファイル取得からチケット作成までの4層

このモジュールは4つの層に分かれています：

1. データ収集層：毎日の早朝に、各チャネルからの照合ファイルを定期的に取得します（微信の場合はgz圧縮のCSV、アリババの場合はZIP、銀聯の場合は定長テキスト）。これらを内部の`ChannelBill`構造に統合し、データベースに保存します。
2. データ集約層：プラットフォーム上の注文を「加盟店＋チャネル＋日付」という次元で集約し、注文の件数、注文金額、手数料、返金額を計算します。同様に、チャネルの請求書も同じ次元で集約されます。
3. 対照エンジン層：チャネル請求書を基準にして、プラットフォームの注文と左側を接続し、4つのフィールドを一つ一つ比較します：注文番号、金額、状態、時間。差異は4つのカテゴリーに分けられます：金額が多い（チャネルにはあるがプラットフォームにはない）、金額が少ない（プラットフォームにはあるがチャネルにはない）、金額が一致しない、状態が一致しない。
4. 差異処理層：差異は自動的に処理され、自動的に処理可能な場合は自動的に消除されます（例：日間を超える清算）。自動的に処理できない場合は、運営チケットシステムに引き継がれ、それに添付された原始文書も同時に提供されます。

## 集計してから一件ずつ突き合わせる

集約クエリでは、1つのSQLで4つの指標を同時に計算し、テーブルを何度もスキャンする手間を省きます。

```sql
SELECT merchant_id, channel, trade_date,
       COUNT(*) AS order_count,
       SUM(amount) AS total_amount,
       SUM(fee) AS total_fee,
       SUM(refund_amount) AS total_refund
FROM orders
WHERE trade_date = ?
GROUP BY merchant_id, channel, trade_DATE
```

GORMでは、直接`Scan`を使って構造体の切片を取得します：

```go
type Aggregate struct {
    MerchantID  string
    Channel     string
    TradeDate   string
    OrderCount  int64
    TotalAmount decimal.Decimal
    TotalFee    decimal.Decimal
    TotalRefund decimal.Decimal
}

var platformAggs []Aggregate
db.WithContext(ctx).Raw(`
    SELECT merchant_id, channel, DATE(paid_at) AS trade_date,
           COUNT(*) AS order_count,
           SUM(amount) AS total_amount,
           SUM(fee) AS total_fee,
           COALESCE(SUM(refund_amount),0) AS total_refund
    FROM orders
    WHERE paid_at >= ? AND paid_at < ?
    GROUP BY merchant_id, channel, DATE(paid_at)
`, start, end).Scan(&platformAggs)
```

各エントリを個別に比較し、channel billを使用してplatform orderと連携させ、メモリ内で処理します（両方のデータを日付に応じて分割し、1日分のデータ量は制御可能です）。

```go
type DiffType string

const (
    DiffShort       DiffType = "SHORT"        // 平台有渠道无
    DiffLong        DiffType = "LONG"         // 渠道有平台无
    DiffAmount      DiffType = "AMOUNT_MISMATCH"
    DiffStatus      DiffType = "STATUS_MISMATCH"
)

type Diff struct {
    Type       DiffType
    OutTradeNo string
    Platform   *Order
    Channel    *ChannelBill
    Reason     string
}

func Reconcile(platform map[string]*Order, channel map[string]*ChannelBill) []Diff {
    var diffs []Diff
    seen := make(map[string]struct{}, len(platform))

    for no, cb := range channel {
        seen[no] = struct{}{}
        po, ok := platform[no]
        if !ok {
            diffs = append(diffs, Diff{Type: DiffLong, OutTradeNo: no, Channel: cb,
                Reason: "渠道存在订单但平台无记录"})
            continue
        }
        if !po.Amount.Equal(cb.Amount) {
            diffs = append(diffs, Diff{Type: DiffAmount, OutTradeNo: no,
                Platform: po, Channel: cb, Reason: "金额不一致"})
            continue
        }
        if po.Status == "PAID" && cb.Status == "REFUNDED" {
            diffs = append(diffs, Diff{Type: DiffStatus, OutTradeNo: no,
                Platform: po, Channel: cb, Reason: "平台未同步退款状态"})
        }
    }
    for no, po := range platform {
        if _, ok := seen[no]; !ok {
            diffs = append(diffs, Diff{Type: DiffShort, OutTradeNo: no, Platform: po,
                Reason: "平台存在订单但渠道无记录"})
        }
    }
    return diffs
}
```

## 自動で消し込める差異は運用担当者に回さない

差異処理には責任連鎖が使用され、各ルールはまず自分自身で処理を試みます。処理できない場合は、さらに下流に伝送します。短納金の典型的な例は、日間清算です：プラットフォームは今日の勘定を記録し、チャネルの請求書は翌日に現れます。翌日の請求書を確認し、金額が合致すれば自動的に処理されます。

```go
type Handler interface {
    Handle(ctx context.Context, diff Diff) (resolved bool, err error)
}

type CrossDayHandler struct{ next Handler }

func (h *CrossDayHandler) Handle(ctx context.Context, diff Diff) (bool, error) {
    if diff.Type != DiffShort || diff.Platform == nil {
        return h.next.Handle(ctx, diff)
    }
    // 短款可能是渠道 T+1 清算，查次日账单
    var cb ChannelBill
    err := db.WithContext(ctx).Where("out_trade_no = ? AND trade_date = ?",
        diff.OutTradeNo, diff.Platform.PaidAt.AddDate(0,0,1).Format("2006-01-02")).
        First(&cb).Error
    if err == nil && cb.Amount.Equal(diff.Platform.Amount) {
        return true, markResolved(ctx, diff, "跨日清算自动核销")
    }
    return h.next.Handle(ctx, diff)
}
```

## 気づきにくい時差の問題

チャネル請求書の「取引日」は通常、チャネル側の時区（微信やアリペイは北京時間）で表示されますが、私たちのデータベースではUTCで保存されています。23:50に行われる取引については、プラットフォームではT日と計算されますが、チャネルではT+1日と計算されることがあります。これにより、多くの偽の違いが生じることになります。ですから、集約する際には`CONVERT_TZ`を使用するか、アプリケーション層で加盟店の時区に応じて日を明確に分ける必要があります。

金額の比較には必ず十進数を使用し、比較前にまず通貨の統一を行います。米ドルで注文された場合、人民元での比較に誤りがあることがありますが、それはまだまだ軽度の問題です。しかし、実際にそのような問題が発生した場合は、通貨の一致性チェックを追加しました。

手数料の差異は最も面倒な問題です。チャネルごとに規則が異なり、私たちは自分の請求エンジンに基づいて計算します。両方の規則が異なるため、差異が生じるのは当然です。その後、特別に`fee_adjustment`というテーブルを作成し、1回の請求額が0.01元未満の場合、その差額を自動的に「手数料の残り」という科目に振り分け、警告を出しませんでした。

照合タスクは、チャネルファイルが準備されていないために再実行される可能性があります。そのため、差異のタスクは`(trade_date, out_trade_no, diff_type)`によって一意なインデックスを付けます。これにより、重複したタスクが運営に迷惑をかけるのを防ぎます。

一度は時間単位で集計しようと思いましたが、実際に実行してみると、チャネルごとの請求書は本来日単位で管理されているもので、時間単位で集計すると複雑さが増すことがわかりました。そのため、最終的には日単位、または加盟店ごとの請求書を細分化して管理することにしました。

## 差異の記録をどう処理するか {#后来}

オンラインになった後、毎日自動的に1回の照合を行います。自動的に処理される違いは、システムが直接処理します。残りの部分は、証明書と共にチケットにまとめられ、運営側は元の請求書から結果まで一連の流れで確認できます。

> カバー写真：[ccPixs.com / Flickr](https://www.flickr.com/photos/86530412@N02/7953227784) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
