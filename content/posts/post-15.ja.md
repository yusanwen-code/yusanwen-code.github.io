---
title: "RSA 署名付き JWT で複数システムのシングルサインオンを実現する"
slug: "post-15"
date: 2024-04-12T10:30:00+08:00
draft: false
image: /images/post-15-cover.jpg
tags: ["JWT", "SSO", "RSA"]
categories: ["セキュリティ"]
description: "RSA で署名した JWT を使い、一度のログインで複数のシステムを利用できるようにする。"
---

## HMAC の制約

私たちがあるテクノロジー会社で共通認証基盤を運営している際、複数のビジネスシステム（共通決済プラットフォーム、データガバナンスサービス、ナレッジベースのQ&Aサービスなど）がそれぞれログイン状態を管理していました。ユーザーがシステム間を移動する際には、繰り返しログインする必要がありました。当初はHMACの対称署名を使ってJWTを発行することを考えましたが、その場合、すべての下流システムが同じキーを持っている必要があり、キーが漏れれば認証システム全体が崩壊することになります。また、キーを交換するには、すべてのビジネスユニットに通知する必要があり、運用コストが非常に高くなります。

最終的にRSA非対称署名を選択しました。共通認証基盤が秘密鍵を使用してJWTを発行し、各業務システムは公開鍵のみを使用して署名を確認します。秘密鍵は常に認証基盤に保管されます。

## 秘密鍵で署名し、公開鍵で検証する

全体的プロセスは以下の通りです：ユーザーが共通認証基盤にログインした後、認証基盤はRSAの秘密鍵を使用してAccess TokenとRefresh Tokenを発行し、これらをCookieに記録するか、またはAuthorizationヘッダーを通じて返信します。ビジネスシステムはゲートウェイ層で公開鍵を使用してローカルで署名検証を行います。そのため、毎回認証基盤にリクエストを送る必要はなく、認証基盤の負担も軽減されます。

JWTには、user_id、app_id、team_id、roles、exp、iss、audといった情報が含まれています。issは常にpassportとして固定され、audは対象のアプリケーションのAppIDです。これにより、トークンが他のアプリケーションで悪用されるのを防ぎます。Access Tokenの有効期間は2時間、Refresh Tokenの有効期間は7日間です。更新する際には新しいトークンに変更されます。

## 実装に使う二つの関数

```go
import (
    "crypto/rsa"
    "time"

    "github.com/golang-jwt/jwt/v5"
)

type Claims struct {
    UserID int64    `json:"user_id"`
    AppID  string   `json:"app_id"`
    TeamID int64    `json:"team_id"`
    Roles  []string `json:"roles"`
    JTI    string   `json:"jti"`
    jwt.RegisteredClaims
}

func (s *Service) SignToken(c *Claims, ttl time.Duration) (string, error) {
    c.RegisteredClaims = jwt.RegisteredClaims{
        Issuer:    "passport",
        Audience:  jwt.ClaimStrings{c.AppID},
        ExpiresAt: jwt.NewNumericDate(time.Now().Add(ttl)),
        IssuedAt:  jwt.NewNumericDate(time.Now()),
        ID:        c.JTI,
    }
    tok := jwt.NewWithClaims(jwt.SigningMethodRS256, c)
    return tok.SignedString(s.privKey) // *rsa.PrivateKey
}

func ParseToken(pub *rsa.PublicKey, tokenStr string) (*Claims, error) {
    claims := &Claims{}
    tok, err := jwt.ParseWithClaims(tokenStr, claims, func(t *jwt.Token) (interface{}, error) {
        if _, ok := t.Method.(*jwt.SigningMethodRSA); !ok {
            return nil, fmt.Errorf("unexpected signing method: %v", t.Header["alg"])
        }
        return pub, nil
    })
    if err != nil || !tok.Valid {
        return nil, err
    }
    return claims, nil
}
```

署名のロジックは、各ビジネスシステムのgRPC/HTTPインターポーラー内に配置されています。公開鍵は設定センターを通じて配布されます。キーのローテーションもサポートされており、共通認証基盤では新旧の両方の秘密鍵を同時に使用できます。公開鍵のエンドポイントはJWKSを通じて公開され、ビジネスシステムは定期的にキャッシュを取得します。

## alg=none と他の二つの落とし穴

一つ目は、alg=noneの攻撃です。ParseWithClaimsのコールバックでは、t.MethodがRS256であることを必ず確認する必要があります。ヘッダー内のalgを信頼することはできません。

二つ目は、JWTを自動的に無効化することはできない点です。私たちはRedisを使用してブロックリストを管理しており、ログアウト時にjtiを記録し、トークンが自然に期限切れになるまでブロックリストから外しません。その代わり、各リクエストでRedisのクエリが一度増えることになりますが、pipelineとローカルな短期キャッシュを利用することで、許容できるレベルに抑えています。

第三の問題は、キーを切り替える初期段階でのミスです。新しい秘密鍵で発行されたトークンは、既存のビジネスシステムがまだ新しい公開鍵を利用していないため、署名検証が失敗しました。その後、二つの秘密鍵を使用してトークンを発行するように変更し、JWKSを10分間キャッシュした後、公開鍵を送信してから秘密鍵を切り替えることで、問題は解決されました。

## 公開鍵の配布とログアウト {#后来}

RSAの非対称署名により、秘密鍵は認証基盤に留まり、下流側では公開鍵のみが保持されるため、安全性と拡張性はHMACよりも優れています。短い有効期間のAccess TokenやRefresh Tokenの使用、そしてRedisのブラックリストとの組み合わせにより、複数のビジネスシステムにおけるSSOが実現できます。今後、微信、企微、Feishuなどのログイン機能を導入する際にも、発行元を追加するだけで済み、署名検証の側面では変更する必要がありません。

> カバー写真：[pixishared / Flickr](https://www.flickr.com/photos/60614544@N02/6878462778) · [CC BY-SA 2.0](https://creativecommons.org/licenses/by-sa/2.0/)
