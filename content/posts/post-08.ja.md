---
title: "決済注文のステートマシン設計。注文の作成から支払い、精算まで"
slug: "post-08"
date: 2023-12-24T10:30:00+08:00
draft: false
image: /images/post-08-cover.jpg
tags: ["ステートマシン", "注文システム", "DDD"]
categories: ["決済"]
description: "複数の注文種別に対応する決済基盤で状態遷移を管理する。"
---

## 状態が if 文のあちこちに散らばっていた

共通決済プラットフォームを引き継いた当初、注文の状態は、`if order.Status == "paid"`という条件文で、様々な場所に散在していました。3つの側面が同じ注文テーブルを共有していましたが、それぞれの側面には異なる関心がありました：C端のユーザーは返金が可能かどうかを確認し、加盟店はお金が入金されているかどうかを確認し、運営側は手動での帳簿調整が可能かどうかを確認していました。

最も辛いのは、一括支払いが成功した際のコールバックが、注文、請求書、決済の3つの表を同時に更新してしまったことです。トランザクションが一括されているため、偶発的なコールバックの再実行が直接状態を混乱させてしまいました。

その後、私は一つのことを理解しました。注文の状態は、単にビジネスコードによって割り当てられるものではなく、明示的な状態機構にまとめる必要があります。どの状態がどの状態へと移行可能か、移行時にどのような副作用が発生するかを明確に定義する必要があります。

## 状態遷移表にまとめる

私は注文を「Aggregation Root Order」という抽象概念に置き換えました。状態は列挙値で表されます：

```
CREATED → PAYING → PAID → SETTLING → SETTLED
                 ↘ FAILED
PAID → REFUNDING → REFUNDED
任意非终态 → CLOSED
```

3つの重要なポイント：外部から送り込まれる情報は、特定の領域のイベントです。例えば、「PaySucceeded」のようなものです。これを、アグリゲーターのルートが自動的に判断できるかどうかが重要です。状態マシンによって引き起こされる副作用、例えばアカウントの取引履歴、請求書の生成、メッセージの送信などは、同じトランザクションに保存されるか、またはOutboxに送られるかを決定します。これらは直接操作されることはできません。チャージ、消費、返金などの様々なタイプの注文は、同じ状態図を使用します。違いは、OrderTypeによって決定され、許可されるイベントのサブセットや後置プロセッサによって決まります。

状態マシンの核心を、一連のスイッチではなく、一つの転移表に表すことにしました。

```go
type OrderStatus string
type OrderEvent string

const (
    StatusCreated  OrderStatus = "CREATED"
    StatusPaying   OrderStatus = "PAYING"
    StatusPaid     OrderStatus = "PAID"
    StatusFailed   OrderStatus = "FAILED"
    StatusSettling OrderStatus = "SETTLING"
    StatusSettled  OrderStatus = "SETTLED"
    StatusClosed   OrderStatus = "CLOSED"
    StatusRefunding OrderStatus = "REFUNDING"
    StatusRefunded OrderStatus = "REFUNDED"
)

type transition struct {
    From   OrderStatus
    Event  OrderEvent
    To     OrderStatus
    Hook   func(ctx context.Context, o *Order, tx *gorm.DB) error
}

var transitions = []transition{
    {StatusCreated, "PAY", StatusPaying, hookLockAmount},
    {StatusPaying, "PAY_SUCCESS", StatusPaid, hookRecordBill},
    {StatusPaying, "PAY_FAIL", StatusFailed, hookReleaseAmount},
    {StatusPaid, "SETTLE", StatusSettling, nil},
    {StatusSettling, "SETTLE_DONE", StatusSettled, hookNotifyMerchant},
    {StatusPaid, "REFUND", StatusRefunding, hookCreateRefundOrder},
    {StatusRefunding, "REFUND_DONE", StatusRefunded, hookReverseBill},
}
```

アプリケーション層は、イベントのロードやApplyメソッドの処理のみを担当し、また、データベースの内容は自分で調べる必要があります。

```go
func (o *Order) Apply(ctx context.Context, ev OrderEvent, tx *gorm.DB) error {
    for _, t := range transitions {
        if t.From == o.Status && t.Event == ev {
            if t.Hook != nil {
                if err := t.Hook(ctx, o, tx); err != nil {
                    return err
                }
            }
            o.Status = t.To
            o.UpdatedAt = time.Now()
            return tx.Save(o).Error
        }
    }
    return fmt.Errorf("illegal transition: %s --%s-->", o.Status, ev)
}
```

そのため、コールバックの入り口は非常にシンプルになりました。冪等性はout_trade_noによって保たれ、イベントの唯一のキーによって管理されます：

```go
func (h *PayHandler) WxNotify(c *gin.Context) {
    var req WxPayNotify
    if err := c.ShouldBindJSON(&req); err != nil {
        c.String(400, "fail")
        return
    }
    err := h.db.Transaction(func(tx *gorm.DB) error {
        var o Order
        if err := tx.Where("out_trade_no = ?", req.OutTradeNo).First(&o).Error; err != nil {
            return err
        }
        if req.Result == "SUCCESS" {
            return o.Apply(c.Request.Context(), "PAY_SUCCESS", tx)
        }
        return o.Apply(c.Request.Context(), "PAY_FAIL", tx)
    })
    if err != nil {
        c.String(500, "fail")
        return
    }
    c.String(200, "success")
}
```

## 三つの判断

最初に、成熟したFSMライブラリを導入しようと考えました。状態図を見ると、それほど複雑ではありません。ライブラリを導入することで、チームはまずDSLを一度学ぶ必要がありました。最終的には、1つのテーブルと1つのメソッドだけで済むようになり、可読性が向上しました。

コールバックと自発的なクエリの競合は本当に厄介な問題です。微信のコールバックが遅れる場合、タイムリーな補充タスクがまず注文をPAIDに移動させ、その後コールバックが来ると、違法な遷移が発生します。解決策としては、移動表に「冪等」ルールを追加することができます。同態イベントは直接nilを返し、エラーを報告しません。PAIDがPAY_SUCCESSを受け取った場合、それを見逃しても問題ありません。

決算を別の図形で表すかどうか、私も迷ったことがあります。一時は、決算を別の「Settlement」アグリゲートとして分けることも考えましたが、業務上の決算は必ず何らかの支払い済みの注文に依存するため、一貫性を保つことが非同期化よりも重要だと考え、注文の状態機構内に留め、SETTLINGとSETTLEDという二つの状態で表現することにしました。

## 返金と分配を追加するとき {#后来}

状態マシンの価値は、業務ルールを様々な場所に散らばっているものから、目に見える場所にまとめることにあります。その後、返金、課金分配、国際支払いなどの機能を追加する際には、まず状態マップ上に新しい状態や新しいイベントを記述し、その後でコードを書きます。この順序によって、チームは多くの状態の混乱を避けることができました。

> カバー写真：[Kecko / Flickr](https://www.flickr.com/photos/70981241@N00/7632054886) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
