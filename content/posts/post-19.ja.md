---
title: "交換可能な Provider で SMS、メール、認証コードを管理する"
slug: "post-19"
date: 2024-06-13T10:30:00+08:00
draft: false
image: /images/post-19-cover.jpg
tags: ["Provider", "抽象", "拡張性"]
categories: ["デザインパターン"]
description: "SMS 認証コードの送信先プロバイダーを設定で差し替える。"
---

## 増え続ける配信経路

認証基盤は、ログイン、登録、パスワードの復元など、すべての処理において認証コードの使用が不可欠です。初期段階ではテンセントクラウドのSMSのみを受け付けていましたが、すぐに要求が増えました。国内ユーザーはSMSを利用し、海外ユーザーはメールを利用する必要があります。また、グラフィック認証コードを使用して、スパイク防止の対策も必要です。さらに、運営側からは、マーケティングメールと業務メールを別々のチャンネルで送るよう要請されました。

もしこれらのロジックをサービス内に固定してしまうと、新しいチャンネルを追加するたびに、ビジネスコードを変更し、再びリリースする必要があります。しかも、各サプライヤーのAPIの違いが大きいため、コードはどんどん複雑になってしまいます。私たちは、Providerという抽象層を導入する必要があります。そうすれば、ショートメッセージ、メール、認証コードの送信が、設定可能で、取り外し可能なものになるのです。

## 業務処理はインターフェースに依存し、実装は設定で選ぶ

インターフェースはわずか3つだけです：SMSProvider、EmailProvider、CaptchaProvider。各インターフェースには2〜3つのメソッドがあります。ビジネスサービスはインターフェースにのみ依存し、どのプロバイダを使用するかは設定によって決まります。プロバイダのインスタンスはファクトリメソッドを通じて作成され、設定はデータベースに保存されます。アプリケーション/チームごとに設定をカバーすることができます。設定を変更した場合は、設定センターを通じてリアルタイムでロードされ、再起動する必要はありません。

認証コード自体と送信チャンネルは分離されています：認証基盤が認証コードを生成し、Redisに保存した後、呼び出されたProviderを通じて送信します。Providerは「送信」だけを担当し、認証コードのライフサイクルには一切関与しません。

## 登録と注入、サーキットブレーカーとフォールバック

各社の具体的な実装は、それぞれのパッケージ内に収められており、init()関数を使ってファクトリーに登録されます：

```go
type SMSProvider interface {
    Send(ctx context.Context, phone, tplID string, params map[string]string) error
    Name() string
}

type EmailProvider interface {
    Send(ctx context.Context, to, subject, body string) error
    Name() string
}

type ProviderFactory func(cfg map[string]string) (SMSProvider, error)

var smsProviders = map[string]ProviderFactory{}

func RegisterSMS(name string, f ProviderFactory) {
    smsProviders[name] = f
}

type VerifyService struct {
    sms   SMSProvider
    email EmailProvider
    rdb   *redis.Client
}

func (s *VerifyService) SendCode(ctx context.Context, channel, target string) error {
    code := genCode(6)
    key := fmt.Sprintf("verify:%s:%s", channel, target)
    if err := s.rdb.Set(ctx, key, code, 5*time.Minute).Err(); err != nil {
        return err
    }
    switch channel {
    case "sms":
        return s.sms.Send(ctx, target, "login_tpl",
            map[string]string{"code": code})
    case "email":
        return s.email.Send(ctx, target, "登录验证码",
            "您的验证码是 "+code)
    }
    return ErrUnsupportedChannel
}
```

テンセントクラウドのSMSやSMTPメールなどの機能は、それぞれのパッケージ内でinit()関数によって登録され、Wireの注入時には設定に基づいて選択されます。Provider層では、フラッドバックアップやデグレード機能も追加されています。SMSチャンネルが失敗した場合は、自動的にメールにデグレードされます（ただし、ユーザーがメールアドレスを登録している場合に限ります）。また、このデグレードの状況を記録し、アラート通知に使用されます。

## 三つの落とし穴

最初は、SMSProviderの定義が細かすぎて、署名やテンプレートの管理まで含まれてしまい、異なるサプライヤーのAPIの違いが大きすぎて、統一されたインターフェースが実現できませんでした。その後、Send機能のみを残し、テンプレートと署名はサプライヤーのコントロールパネルで設定されるようになり、認証基盤ではtplIDとパラメータのみを送信するようになりました。

二つ目は、熱起動の設定です。初期段階では、直接 Provider のポインタを置き換えます。その結果、読み取り側がデータの半分しか読み取れていない可能性があり、並行処理での読み書きに問題が生じます。その後、atomic.Valueを使用して現在の Providerを保存するように変更しました。この変更により、全体を一括して置き換えることができ、読み取り側にロックがかからず、問題が解決しました。

第三に、スキャン防止の機能があります。プロバイダーの外側には、トラフィックを制限する仕組みがあります。同じ携帯番号では、60秒以内に1回しかメッセージを送信できず、1日で最大10件までです。これにより、送信機能が悪用されることを防ぎます。

## プロバイダーをもう一社追加する {#后来}

この抽象化の処理が完了した後、通知チャネルはハードコーディングから設定に変わりました。新たなサプライヤーを追加し、インターフェースの実装や工場への登録を行い、ビジネスコードに変更はありません。

同じアプローチは、ナレッジベースのQ&AサービスにおけるLLMのアダプター層にも適用されました。OpenAI、Azure、VLLM、HuggingFaceといった各サプライヤーを統一化し、ビジネスロジックはインターフェースに依存し、具体的な実装は設定によって選ばれます。これもまた、同じ設計パターンに他なりません。

> カバー写真：[espensorvik / Flickr](https://www.flickr.com/photos/28478778@N05/5729002702) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
