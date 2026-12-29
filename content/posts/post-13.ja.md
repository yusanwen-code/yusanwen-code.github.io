---
title: "モノリスから共通アカウント基盤へ。認証サービスの設計を考える"
slug: "post-13"
date: 2024-03-11T10:30:00+08:00
draft: false
image: /images/post-13-cover.jpg
tags: ["認証", "アカウント基盤", "アーキテクチャ"]
categories: ["アーキテクチャ"]
description: "複数のサービスが使う認証基盤をゼロから設計した過程。"
---

## 4システムに4種類のログイン

2023年末に私があるテクノロジー会社に入社した時、社内の各業務システムにはそれぞれのログインシステムがありました。統一された支払いプラットフォーム用のアカウント、データガバナンスサービス用のアカウント、データセット管理サービス用のアカウント、そしてナレッジベースのQ&Aサービス用のアカウントがありました。従業員は4、5つのパスワードを覚えておかなければならず、退職してもアカウントをきちんと閉じることができませんでした。外部の顧客が一方のシステムで登録を済ませた後、別のシステムに移動する際には、再度登録する必要がありました。運用とセキュリティのチームは、これらを統一できるようにしてほしいと頻繁に要望していました。

これが共通認証基盤の出発点です。しかし、すぐに一つのことを理解しました：単にユーザーステーブルを抽出するだけでは問題を解決できないということです。身分をどう統一するか、認証方法をどう拡張するか、アプリケーション間でどのように信頼関係を築くか、これら3つの問題は避けられません。

## 主要ドメインの切り分け

私は共通認証基盤を5つの領域に分けました：

1. アイデンティティ領域：全世界的に一意な`UserID`（Snowflakeによって生成されます）。ユーザーは、パスワン、携帯電話、メールアドレス、微信/企業メッセ/飛書のOAuthなど、複数の認証手段を使用することができます。
2. アプリケーション領域：各接続者には独自の`AppID/AppSecret`があり、コールバックアドレス、認証方法、利用可能なログインプロバイダーが設定されています。
3. 組織エリア：`AppRole`を使用してチーム/テナントの隔離を行います。ユーザーは異なるアプリケーション内で異なる役割を持つことができます。RBACの権限モデルは認証基盤にあり、リソースの権限は依然としてビジネスシステムが管理しています。
4. セッション領域：認証基盤が一元的にJWT（RSA秘密鍵署名）を発行します。業務システムは、JWKSの公開鍵を使用してローカルで署名検証を行い、リソースの取得は行われません。
5. プロバイダー領域：ショートメッセージ、メール、CAPTCHA、ソーシャルログインなどは、すべて取り外し可能なインターフェースとして実装されています。デフォルトでは、Tencent CloudのSMS/SES/Captchaが実装されています。将来的には、アリババや自前のシステムに変更することができます。それには、単に実装を追加するだけです。

技術的な側面では、go-zeroを使用してRPCサービスを分割し、Wireを使用して依存注入を行い、Service/DAOを階層化して構築しています。

## 層の構成と実装の要点

全体を層別に整理するという方法です：

```
passport/
├── api/              # HTTP 网关 (go-zero rest)
│   ├── handler/
│   └── middleware/
├── rpc/              # gRPC 服务
│   ├── user/
│   ├── app/
│   ├── auth/
│   └── org/
├── internal/
│   ├── service/      # 业务编排
│   ├── dao/          # 数据访问
│   ├── provider/     # 可插拔 Provider
│   └── token/        # JWT 签发/JWKS
└── wire/
```

プロバイダー APIは、取り替え可能な重要な要素です：

```go
type SMSProvider interface {
    Send(ctx context.Context, phone, tmplID string, params map[string]string) error
}

type EmailProvider interface {
    Send(ctx context.Context, to, subject, body string) error
}

type CaptchaProvider interface {
    Verify(ctx context.Context, ticket, randstr string) error
}
```

ワイヤーを注入する際には、設定に従って選択してください。

```go
func NewSMSProvider(cfg config.SMS) provider.SMSProvider {
    switch cfg.Provider {
    case "tencent":
        return tencent.NewSMS(cfg.Tencent)
    case "aliyun":
        return aliyun.NewSMS(cfg.Aliyun)
    default:
        return noop.NewSMS()
    }
}
```

ログインの入口は `AuthService` を使用して一元管理されます。パスワード、ショートメッセージ、ソーシャルログインに関わらず、最終的には「証明書の交換 → UserIDの取得 → Tokenの発行」という同じプロセスにまとめられます。

```go
type AuthService struct {
    userDao   dao.UserDAO
    credDao   dao.CredentialDAO
    tokenSvc  *token.Service
    providers provider.Container
}

func (s *AuthService) Login(ctx context.Context, req *LoginRequest) (*TokenPair, error) {
    var userID int64
    var err error
    switch req.GrantType {
    case "password":
        userID, err = s.loginByPassword(ctx, req.AppID, req.Account, req.Password)
    case "sms":
        userID, err = s.loginBySMS(ctx, req.AppID, req.Phone, req.Code)
    case "social":
        userID, err = s.loginBySocial(ctx, req.AppID, req.Provider, req.Code)
    default:
        return nil, ErrUnsupportedGrantType
    }
    if err != nil {
        return nil, err
    }
    return s.tokenSvc.Issue(ctx, userID, req.AppID)
}
```

JWTの発行にはRSAの秘密鍵が使用され、公開鍵はJWKSエンドポイントを通じて公開されます：

```go
func (s *Service) Issue(ctx context.Context, userID int64, appID string) (*TokenPair, error) {
    now := time.Now()
    claims := Claims{
        UserID: userID,
        AppID:  appID,
        RegisteredClaims: jwt.RegisteredClaims{
            Issuer:    "passport",
            Subject:   strconv.FormatInt(userID, 10),
            Audience:  jwt.ClaimStrings{appID},
            ExpiresAt: jwt.NewNumericDate(now.Add(2 * time.Hour)),
            IssuedAt:  jwt.NewNumericDate(now),
            ID:        snowflake.NextID(),
        },
    }
    accessToken, err := jwt.NewWithClaims(jwt.SigningMethodRS256, claims).
        SignedString(s.privKey)
    // refresh token 省略
    return &TokenPair{AccessToken: accessToken, ...}, nil
}
```

## 一番難しかったユーザーの統合

5つのドメインの中で、最も厄介なのは「アイデンティティ」です。ユーザーが最初に微信でログインし、その後で携帯番号で登録する場合、同一人物として認識された後、それらの情報を統合する必要があります。私の方法としては、`user_bindings`というテーブルを作成し、証明書とユーザー情報を多対一の関係にします。統合する際には、古い証明書を新しいUserIDにマッチさせ、監査ログを記録します。

問題は後から続きます：業務システムの外鍵で参照されているのは、依然として古いUserIDです。各システムにイベント通知を送り、IDのマッピングを行う必要があります。この作業は、当初決定した時の想定以上に大変です。

## 失効処理、組織ツリー、プロバイダーの段階的な切り替え

JWTの無効化は、古くから議論されているテーマです。私たちは短いAccessToken（2時間）と長いRefreshToken（7日間）を使用しています。RefreshTokenはRedisに保存され、いつでも無効化することができます。AccessTokenはブラックリストに登録されず、短い有効期限のため自然に無効になります。ログアウト時には、RefreshTokenのみを無効化します。このような高いセキュリティ要求のあるシーンでは、「トークン版番号」のクレームを追加し、パスワードを変更する際に版番号を増やし、古いトークンは即座に無効化されます。

最初は、組織を認証基盤に設置しようと思っていましたが、各業務システムの組織モデルには大きな違いがあることがわかりました。統一された支払いプラットフォームでは「加盟店」が、データガバナンスサービスでは「チーム」が、ナレッジベースのQ&Aサービスでは「企業」がそれぞれ存在します。無理に統一すると、それは無駄な努力に過ぎません。最終的に、認証基盤では`(app_id, user_id, role_external_id)`というデータのみを保存し、組織名や階層は各業務システムが自ら管理することにしました。

プロバイダーにもグレーイングのニーズがあります。テンセント クラウドのSMSサービスが時々不安定になることがあるため、私は`FanoutProvider`をプロバイダー層に追加しました。各サービス提供者間で重みに基づいて負荷を分散させ、失敗した場合は自動的にフォールバックし、設定は設定センターでホット更新され、再起動する必要はありません。

## 新たな業務を接続してみて {#后来}

共通認証基盤がオンラインになった後、新しいビジネスがSSOに接続するのにかかる時間は半日程度です。退職した従業員のアカウントは、一か所で閉じるだけで、全ての端末からログアウトされます。また、セキュリティ監査にも統一された入口が設けられました。振り返ってみると、アカウントの中台を構築する際には、制約を守ることが重要でした。つまり、身元認証、認証、アプリケーションの信頼という3つのことだけを行い、組織やリソースの権限は明確にビジネスシステムに与えられました。「ログイン」という、各システムで繰り返し行われる作業も、ついに再利用可能なプラットフォーム能力に変わりました。

> カバー写真：[anthony arrigo / Flickr](https://www.flickr.com/photos/34831177@N06/3232156751) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
