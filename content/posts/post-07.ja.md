---
title: "決済基盤を3つに分離し、複数の決済フローを統一する"
slug: "post-07"
date: 2023-12-09T10:30:00+08:00
draft: false
image: /images/post-07-cover.jpg
tags: ["決済", "アーキテクチャ設計", "Gin"]
categories: ["アーキテクチャ"]
description: "利用者、加盟店、管理者の画面を分け、共通の決済処理につなぐ。"
---

## 決済フローがばらばらだった

私はあるテクノロジー会社で、統一された支払いプラットフォームを主導しています。支払いのシナリズムは非常に多様です：端末ユーザー向けのチャージングや購読料の支払い、機関顧客向けの法人送金や一括支払い、そして運営バックエンドでの手動の帳簿調整や返金承認などがあります。これらのロジックをすべて一つのアプリケーションにまとめると、権限の境界が混乱し、アプリケーション間の相互影響が生じ、APIの粒度も統一できなくなります。

私の方法は、3つの端末を分離し、1つの支払いコアを共有することです。ユーザー端、マーチャンター端、管理端はそれぞれ独立して構築され、基盤層では支払いオーダー、状態マシン、チャネル適応、および対照機能を共有します。

## 三つの入口と共通の処理

アクセス層ではGinを使用して、3つの独立したサービスを構築しています。それぞれに独自のルートグループとミドルウェアチェーンがあります。ユーザー端では、OAuth2によるログインが行われ、注文、照会、コールバック受信のみが可能です。マーチャンター端では、AppID/AppSecretのOpenAPI署名認証が行われ、一元的な注文、返金、照会が提供されます。管理端では、運営バックエンドに接続され、RBAC権限、承認、計算、対照表のエクスポートがここで行われます。

三つの端末は直接データベースに接続しない。すべてはgRPCを通じてpayment-coreに接続される。payment-coreは、注文状態機構と支払いチャネルの適応を内包している。

```go
type PaymentService struct {
    db       *gorm.DB
    channels map[string]Channel // channelCode -> adapter
    engine   *billing.Engine     // 动态计费引擎
}

type Channel interface {
    CreateOrder(ctx context.Context, order *Order) (payURL string, err error)
    QueryOrder(ctx context.Context, orderNo string) (*ChannelOrder, error)
    Refund(ctx context.Context, orderNo string, amount int64) error
    ParseCallback(req *http.Request) (*CallbackResult, error)
}

// 统一下单入口，三端最终都走到这里
func (s *PaymentService) CreateOrder(ctx context.Context, req *CreateOrderReq) (*Order, error) {
    // 1. 计费引擎算出应付金额
    amount, err := s.engine.Calculate(ctx, req.BizCode, req.Params)
    if err != nil {
        return nil, err
    }

    order := &Order{
        OrderNo:   snowflake.New().NextID().String(),
        BizCode:   req.BizCode,
        BizID:     req.BizID,
        PayerID:   req.PayerID,
        Amount:    amount,
        Status:    OrderStatusPending,
        Channel:   req.ChannelCode,
        CreatedAt: time.Now(),
    }

    // 2. 落库
    if err := s.db.Create(order).Error; err != nil {
        return nil, err
    }

    // 3. 调起对应渠道
    ch, ok := s.channels[req.ChannelCode]
    if !ok {
        return nil, ErrChannelNotSupported
    }
    payURL, err := ch.CreateOrder(ctx, order)
    if err != nil {
        order.Status = OrderStatusFailed
        s.db.Model(order).Update("status", OrderStatusFailed)
        return nil, err
    }
    order.PayURL = payURL
    return order, nil
}
```

マーチャンズ側の署名認証は、独立したミドルウェアです。署名の検証に加えて、防重放機能も備えています。5分間のタイムウィンドウとnonceを使用した重複防止機能もあります。

```go
func MerchantSignAuth(redis *redis.Client, merchantSvc MerchantService) gin.HandlerFunc {
    return func(c *gin.Context) {
        appID := c.GetHeader("X-App-Id")
        sign := c.GetHeader("X-Sign")
        timestamp := c.GetHeader("X-Timestamp")
        nonce := c.GetHeader("X-Nonce")

        if appID == "" || sign == "" {
            c.AbortWithStatusJSON(401, gin.H{"msg": "missing auth headers"})
            return
        }
        // 防重放：5 分钟时间窗 + nonce 去重
        if math.Abs(float64(time.Now().Unix()-toInt64(timestamp))) > 300 {
            c.AbortWithStatusJSON(401, gin.H{"msg": "timestamp expired"})
            return
        }
        if ok, _ := redis.SetNX(c, "nonce:"+nonce, 1, 5*time.Minute).Result(); !ok {
            c.AbortWithStatusJSON(401, gin.H{"msg": "replayed request"})
            return
        }

        secret, err := merchantSvc.GetAppSecret(c, appID)
        if err != nil {
            c.AbortWithStatusJSON(401, gin.H{"msg": "invalid app"})
            return
        }
        // 按 method + path + timestamp + nonce + body 拼接待签名字符串
        signStr := buildSignString(c, timestamp, nonce)
        if err := rsa.Verify(secret.PublicKey, []byte(signStr), sign); err != nil {
            c.AbortWithStatusJSON(401, gin.H{"msg": "sign verify failed"})
            return
        }
        c.Set("merchant_id", secret.MerchantID)
        c.Next()
    }
}
```

## 四つのトレードオフ

第一に、インターフェースの粒度です。結果として、ユーザー端ではアグリゲートされたDTOが必要であり、注文には商品名や状態の説明が含まれていることがわかりました。また、マーチャンター端では、安定して簡潔なフィールドが必要であり、OpenAPIでは無闇にフィールドを追加してはいけません。管理端では、すべてのフィールドにフィルタリングやページング機能が必要です。私たちはpayment-coreにインターフェースのカットオフを行わせず、各端のAPI層でDTOを個別に構築しました。coreは領域モデルのみを返信し、核心サービスが表示ロジックによって汚染されることを防ぎました。

第二に、コールバックの冪等性についてです。支払いチャネルのコールバックが重複して送信される可能性があります。私たちはorder_noとchannel_trade_noを使用して一意な索引を付けます。重複したコールバックは直接成功と返信され、再発行は行われません。状態マシンにはさらに防御機能があります：Paid状態でPaySuccessを受け取った場合、何も行わず、再発行は行われません。

第三は対照作業です。三つの端末は一つの対照内核を共有し、毎日の早朝にチャネルごとの対照表をローカルオーダーと比較し、差異はエラープールに入れられます。エクスクルーダーをExcelize形式でストリームに書き出し、機関顧客は一度に数十万行を書き出すことができますが、全量を読み込むとOOMになる可能性があります。データの隔離はDAO層でmerchant_idを使用して強制的にフィルタリングされ、加盟店端は自分の名前のオーダーのみを書き出すことができます。

第四に、課金規則があります。一回ごとの課金、月間定額課金、階段価格、チャネル別の料金体系など、異なるビジネスラインごとに計算方法が異なります。私たちはこの規則を「Rule」インターフェースにまとめ、設定を通じて、新しいビジネスラインを追加する際には、単に規則や設定を追加するだけで済みます。基本的なプロセスを変更する必要はありません。

## 注文の状態をどの層で変更するか {#后来}

三端分離の実際には「誰が使っているか」と「どのように支払いを行うか」という二つの点です。認証、権限、DTOの組み立てはアクセス層に、状態機構の一貫性とチャネルの拡張性はコア層に配置されます。支払いシステムにはまた、一つの基準があります：業務コードはオーダーの状態を直接変更してはいけません。すべての処理は状態機構のチェックを経て行われます。

> カバー写真：[The City of Toronto / Flickr](https://www.flickr.com/photos/34608255@N08/10056440086) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
