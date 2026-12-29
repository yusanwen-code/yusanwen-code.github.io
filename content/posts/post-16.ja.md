---
title: "複数アプリの接続設計。AppID、AppSecret、アプリ単位の AccessToken"
slug: "post-16"
date: 2024-04-27T10:30:00+08:00
draft: false
image: /images/post-16-cover.jpg
tags: ["AppID", "AccessToken", "複数アプリ"]
categories: ["認証"]
description: "共通認証基盤でアプリごとに AppID、AppSecret、トークンを管理する。"
---

## 認証情報の共有で曖昧になった境界

共通認証基盤がオンラインになった後、共通決済プラットフォーム、データガバナンスサービス、データセット管理サービス、ナレッジベースのQAサービスなど、多くのアプリケーションが接続されることになります。これらのアプリケーションの形態は様々です：フロントエンドのSPA、バックエンドのサービス間の呼び出し、または第三者の協力パートナーのシステムなどです。もし同じクライアント証明書を共有する場合、権限の境界を明確に区別することができず、あるアプリケーションが攻撃を受けた場合、すべてのシステムに影響を及ぼすことになります。また、アプリケーションごとにレート制限や監査を行うこともできません。

ですから、私たちは多様なアプリケーションに接続可能なシステムが必要です。目標は明確です：各アプリケーションには独立したアイデンティティ、独立したキー、独立したトークンがあり、権限や割り当てはアプリケーションごとに隔離されるべきです。

## アプリごとに識別情報を割り当てる

私たちは、各アプリケーションに一意のAppID（Snowflakeが生成）とAppSecretを発行します。AppSecretはデータベース内でbcryptハッシュ化されて保存され、作成時に一度だけ明文字で返されます。

アプリケーションには、トークンを取得する2種類の方法があります。1つ目は、ユーザーがログインした後、ユーザーレベルのアクセストークンを取得し、そのトークンを該当するAppIDにバインドする方法です。2つ目は、サービス間の呼び出し時にclient_credentialsを使用し、アプリケーションがAppIDとAppSecretを使ってアプリケーションレベルのアクセストークンを取得する方法です。この種のトークンにはユーザーコンテキストは含まれていませんが、app_roleとscopeが含まれており、有効期間は2時間です。ゲートウェイではAppIDに基づいて独立した制限が適用されます。

## AppToken の検証はアプリ、ハッシュの順に

```go
type App struct {
    ID          int64  `gorm:"primaryKey"`
    AppID       string `gorm:"uniqueIndex;size:32"`
    SecretHash  string `gorm:"size:128"`
    Name        string `gorm:"size:128"`
    RedirectURI string `gorm:"size:512"`
    Scopes      string `gorm:"size:512"` // 逗号分隔
    AppRole     string `gorm:"size:32"`
    Status      int8
}

func (s *Service) AppToken(ctx context.Context, appID, secret string) (*Token, error) {
    app, err := s.appDAO.GetByAppID(ctx, appID)
    if err != nil || app.Status != 1 {
        return nil, ErrInvalidApp
    }
    if err := bcrypt.CompareHashAndPassword(
        []byte(app.SecretHash), []byte(secret)); err != nil {
        return nil, ErrInvalidSecret
    }
    claims := &Claims{
        AppID:   app.AppID,
        AppRole: app.AppRole,
        Scopes:  strings.Split(app.Scopes, ","),
        RegisteredClaims: jwt.RegisteredClaims{
            Subject:   app.AppID,
            Issuer:    "passport",
            ExpiresAt: jwt.NewNumericDate(time.Now().Add(2 * time.Hour)),
        },
    }
    return s.issueToken(ctx, claims)
}
```

AppSecretのリセット機能をサポートしています。リセット後、古いAppSecretが使用可能になるまでの10分間の猶予期間があり、その間に新旧のAppSecretを使用することができます。これにより、接続側にスムーズな切り替えの時間を与えることができます。ゲートウェイ層では、各AppIDに応じて独立したQPSクレジュットを設定しています。これにより、あるアプリケーションが認証基盤を占有することを防ぎます。

## 平文での保存を避け、権限を絞る

AppSecretのパスワードは一度しか表示されないため、初期段階では多くの接続者が「保存したパスワードを忘れてしまった」と不満を漏らしていました。その後、Secretのリセットプロセスを追加しましたが、データベースにパスワードを明記することは一切行いませんでした。

もう一つの問題は、clientcredentialsから取得されるTokenの権限が過度に高いことです。初期段階ではAppIDのみで認証を行っていましたが、後にアプリケーションレベルのTokenには必ずscopeが必要とされました。ゲートウェアではscopeに基づいて認証を行い、最小限の権限原則に従っています。

内部サービス間の呼び出しについては、mTLSを考慮しましたが、運用コストが高かったため、使用を断念しました。最終的には、AppID/AppSecretと短期間のトークンを使用し、それにネットワークの隔離やIPアクセスリストを組み合わせています。

## 接続先に割り当てる権限 {#后来}

AppID/AppSecretは、複数のアプリケーションが接続する際の基礎となります。独立したアイデンティティにより、権限の管理やリソースの制限、監査などをアプリケーションごとに分けることができます。アプリケーションレベルのAccess Tokenは、サービス間の呼び出しにおけるアイデンティティの問題を解決しますが、その前提としては、最小限の権限と短い有効期間が設定されている必要があります。私たちはこのシステムを利用して、社内の複数のビジネスシステムに接続しています。新しいアプリケーションを追加するには、管理コントロールパネルで権限を作成し、割り当てるだけでよく、認証基盤のコードは一つも変更する必要がありません。

> カバー写真：[kalleboo / Flickr](https://www.flickr.com/photos/82365211@N00/8203658681) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
