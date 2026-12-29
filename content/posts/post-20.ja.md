---
title: "Tencent Cloud の SMS、SES、Captcha をテナントごとに切り替える"
slug: "post-20"
date: 2024-06-29T10:30:00+08:00
draft: false
image: /images/post-20-cover.jpg
tags: ["Tencent Cloud", "SMS", "マルチテナント"]
categories: ["認証"]
description: "Tencent Cloud の配信チャネルをテナント単位で切り替え、設定を分離する。"
---

## 顧客ごとに異なる配信設定

共通認証基盤は、多くの顧客や内部業務ラインをサポートしています。一部の顧客は、自ら登録したテンセントクラウドのアカウントを使用しており、署名やテンプレートなどは別途申請する必要があります。また、一部の顧客は直接プラットフォームの統一アカウントを使用しています。国内ではショートメッセージを利用し、海外ではSESメールを利用しています。異なるアプリケーションの認証コードテンプレートも異なります。

すべてのテナントが同じテンセントクラウドの設定環境で運用されているため、サインとテンプレートは分離できず、顧客自身が報告するサインも機能しないことになります。したがって、Providerの抽象化に加えて、マルチテナントチャネルを追加する必要があり、この問題を回避することはできません。

## 設定一つに配信経路一つ

核心となるのは、ChannelConfigというテーブルです。team_id + app_id + channelという三元組は、一つのチャネル設定を表しており、その中にはプロバイダの種類、暗号化された証明書、テンプレートID、署名などが含まれています。送信時には、リクエストのコンテキストに基づいて設定を検索し、キャッシュ内の対応するプロバイダのインスタンスを取得します。もし存在しなければ、新しいインスタンスを作成してキャッシュに保存し、その後はずっと同じインスタンスを使用します。

証明書のセキュリティは最低限の要件です：AES-GCM暗号化処理はデータベースに保存され、メインキーはKMSまたは環境変数から読み取ります。明文字はデータベースに保存されません。テンセントクラウドのSDKのクライアントは並行処理に対して安全であり、設定に基づいてキャッシュを再利用できます。すべてのリクエストごとに新しいキャッシュを作成する必要はありません。

## SMS を一通送るまでに検索するもの

```go
type ChannelConfig struct {
    ID        int64  `gorm:"primaryKey"`
    TeamID    int64  `gorm:"uniqueIndex:idx_ch"`
    AppID     string `gorm:"uniqueIndex:idx_ch"`
    Channel   string `gorm:"uniqueIndex:idx_ch"` // sms/email/captcha
    Provider  string `gorm:"size:32"`           // tencent_sms / tencent_ses
    ConfigEnc []byte // AES-GCM 加密的 JSON
    Status    int8
}

type TencentSMSProvider struct {
    client *sms.Client
    appID  string
    sign   string
}

func strPtr(s string) *string { return &s }

func (p *TencentSMSProvider) Send(ctx context.Context,
    phone, tplID string, params map[string]string) error {

    req := sms.NewSendSmsRequest()
    req.SmsSdkAppId = strPtr(p.appID)
    req.SignName = strPtr(p.sign)
    req.TemplateId = strPtr(tplID)
    req.PhoneNumberSet = []*string{strPtr(phone)}
    // 腾讯云模板参数为有序数组，需按模板顺序传
    arr := make([]*string, 0, len(params))
    for _, v := range params {
        arr = append(arr, strPtr(v))
    }
    req.TemplateParamSet = arr
    _, err := p.client.SendSms(ctx, req)
    return err
}
```

プロバイダーでは、キャッシュには sync.Map を使用し、キーは設定内容のハッシュ値を使用します。設定が変更された場合は、データベースを更新し、対応するキャッシュキーを削除します。次のリクエストでは、自動的に再構築されます。カスタマイズされた設定がないテナントの場合は、プラットフォームのデフォルト設定に戻ります。

このプロセスには、人間と機械の認証を確実にするためのステップが追加されています。テンセントクラウドの認証コードを受け取った後、フロントエンドはまず ticket を取得し、バックエンドがテンセントクラウドの API を呼び出して認証を通過させた後でなければ、認証コードを送信することができます。人間と機械の認証に加えて、頻度制限も設定されています。

## 三つの教訓

最初の点は、証明書の暗号化です。これについては何も議論する必要はありません。元々は、秘密キーをテキスト形式でデータベースに保存していましたが、セキュリティ評価の際には直接返されるようにしました。AES-GCMの暗号化に変更した後、主要な秘密キーは環境変数を通じてSecretに注入され、コード内にはハードコーディングされた部分が一切含まれていません。

第二の問題は、テンセントクラウドのSMSのテンプレートパラメータに隠されている点です。これは順序付き配列であり、マップではありません。私たちはマップを使ってパラメータを順番に処理していましたが、順序が不安定で、結果の認証コードや有効期限の入力が逆になっていました。その後、テンプレートで定義されたパラメータの順序に従って配列を明示的に構築することにしました。そうすることで、問題が解決されました。

第三に、周波数制限があります。複数のテナントがデフォルトのアカウントを共有する場合、テンセントクラウドのリソース制限を引き起こす可能性があります。そのため、デフォルトのアカウントに対して、トークンバック制限や警告機能を追加しました。利用頻度が高い顧客には、独自のアカウントを使用するよう指導しています。

## 二種類の顧客に合わせた設定例 {#后来}

多テナントチャネルの切り替えが完了したことで、認証基盤の両方の側面が保護されました。迅速に接続したいユーザーには、プラットフォームの統一設定が適用されます。隔離したいユーザーには、テンセントクラウドのアカウントが既に存在し、署名や証明書は完全に独立しています。暗号化されたストレージ、プロバイダーのキャッシュ、デフォルトのリトライング、ユーザー認証など、これらの機能が組み合わさることで、安全性と使いやすさが確保され、複数のビジネスラインや外部のユーザーの認証コードや通知のニーズにも対応できます。

> カバー写真：[Matthew Summerton / Wikimedia Commons](https://commons.wikimedia.org/w/index.php?curid=53726675) · [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/)
