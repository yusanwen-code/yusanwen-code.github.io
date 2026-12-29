---
title: "OAuth 2.0 と OIDC による認証基盤の実装。authorize、token、userinfo、JWKS"
slug: "post-14"
date: 2024-03-27T10:30:00+08:00
draft: false
image: /images/post-14-cover.jpg
tags: ["OAuth2", "OIDC", "JWT"]
categories: ["セキュリティ"]
description: "OAuth 2.0 と OIDC の各エンドポイントを実装するときに注意した点。"
---

## 独自プロトコルの限界

共通認証基盤の第一版では、内部システム向けのSSOのみを実装していました。これは、カスタム化されたクッキーとセッション方式を使用していました。その後、外部のサードパーティアプリケーションを接続する必要があり、企業の顧客には自分たちの飛書/企微をIDソースとして利用してもらう必要がありました。カスタム化されたプロトコルでは対応できなかったため、私はそれを標準的なOAuth2/OIDCプロバイダーに変換することを決断しました。これにより、プロトコルに準拠するすべてのクライアントが接続できるようになり、認証基盤自身も外部のIDソースと接続することができるようになりました。

標準的なプロトコルは、いくつかのエンドポイントを接続するだけの簡単なことのように思えますが、実際に実装すると、多くのエンジニアリングの詳細が必要になることがわかります。例えば、認証コードのPKCEモード、CSRF防止のためのstate/nonce、リダイレクトURIの厳格なチェック、IDトークンの署名とクレーム、JWKSの公開鍵のローリングなどです。

## 四つのエンドポイント

OIDCはOAuth2にアイデンティティ層を追加しています。核心としては4つのエンドポイントを実現する必要があります：

- `GET /oauth/authorize`：ユーザーのログインと認証の同意を得て、コードを返信します。
- `POST /oauth/token`：access_token、id_token、refresh_tokenをコードで交換するためのリクエストです。
- `GET /oauth/userinfo`：access_tokenを使用してユーザー情報を取得します。
- `GET /.well-known/openid-configuration` および `/oauth/jwks`：ドキュメントの確認と公開鍵の集合の取得。

認証コードモード（Authorization Code）+ PKCEをデフォルトとして設定します。すべてのパブリッククライアントにはPKCEが必須です。クライアントの認証情報は、サービス間の呼び出しに使用されます。

## /authorize でログイン前に検証すること

このエンドポイントではパラメーターを検証してからログイン状態を確認する。未ログインならログイン画面に移し、元の画面に戻れるよう state を渡す。

```go
func (h *OAuthHandler) Authorize(c *gin.Context) {
    var req AuthorizeReq
    if err := c.ShouldBindQuery(&req); err != nil {
        c.String(400, "invalid request")
        return
    }
    app, err := h.appSvc.VerifyRedirectURI(c, req.ClientID, req.RedirectURI)
    if err != nil {
        c.String(400, "invalid redirect_uri")
        return
    }
    if req.ResponseType != "code" {
        c.Redirect(302, appendErr(req.RedirectURI, "unsupported_response_type", req.State))
        return
    }
    // PKCE: code_challenge 必填
    if req.CodeChallenge == "" || req.CodeChallengeMethod != "S256" {
        c.Redirect(302, appendErr(req.RedirectURI, "invalid_request", req.State))
        return
    }

    userID, loggedIn := session.GetUserID(c)
    if !loggedIn {
        c.Redirect(302, "/login?redirect="+url.QueryEscape(c.Request.RequestURI))
        return
    }

    code, err := h.authSvc.CreateAuthCode(c, AuthCode{
        AppID:           app.AppID,
        UserID:          userID,
        RedirectURI:     req.RedirectURI,
        Scope:           req.Scope,
        Nonce:           req.Nonce,
        CodeChallenge:   req.CodeChallenge,
        ExpiresAt:       time.Now().Add(60 * time.Second),
    })
    if err != nil {
        c.String(500, "server error")
        return
    }
    u, _ := url.Parse(req.RedirectURI)
    q := u.Query()
    q.Set("code", code)
    q.Set("state", req.State)
    u.RawQuery = q.Encode()
    c.Redirect(302, u.String())
}
```

## /token で code と PKCE を確認してからトークンを発行する

クライアントがコードを受け取った後、トークンを交換します。サーバー側では、コードとPKCE検証器のチェックが行われ、両方が通過した後に認証を発行します。

```go
func (h *OAuthHandler) Token(c *gin.Context) {
    if err := c.Request.ParseForm(); err != nil {
        c.JSON(400, tokenErr("invalid_request"))
        return
    }
    grant := c.PostForm("grant_type")
    clientID, secret, ok := c.Request.BasicAuth()
    if !ok {
        c.JSON(401, tokenErr("invalid_client"))
        return
    }
    app, err := h.appSvc.Authenticate(c, clientID, secret)
    if err != nil {
        c.JSON(401, tokenErr("invalid_client"))
        return
    }

    switch grant {
    case "authorization_code":
        code := c.PostForm("code")
        verifier := c.PostForm("code_verifier")
        ac, err := h.authSvc.ConsumeAuthCode(c, code, app.AppID)
        if err != nil {
            c.JSON(400, tokenErr("invalid_grant"))
            return
        }
        if !pkce.Verify(ac.CodeChallenge, verifier) {
            c.JSON(400, tokenErr("invalid_grant"))
            return
        }
        pair, err := h.tokenSvc.Issue(OIDCTokenInput{
            UserID:   ac.UserID,
            AppID:    app.AppID,
            Nonce:    ac.Nonce,
            Scope:    ac.Scope,
            AuthTime: ac.CreatedAt,
        })
        if err != nil {
            c.JSON(500, tokenErr("server_error"))
            return
        }
        c.JSON(200, gin.H{
            "access_token":  pair.AccessToken,
            "id_token":      pair.IDToken,
            "refresh_token": pair.RefreshToken,
            "token_type":    "Bearer",
            "expires_in":    7200,
            "scope":         ac.Scope,
        })
    case "refresh_token":
        // 省略：验证 refresh token 并重新签发
    }
}
```

PKCEの検証自体には特別な秘訣はありません。単にSHA256とBase64URLを組み合わせるだけです。

```go
func Verify(challenge, verifier string) bool {
    sum := sha256.Sum256([]byte(verifier))
    computed := base64.RawURLEncoding.EncodeToString(sum[:])
    return subtle.ConstantTimeCompare([]byte(computed), []byte(challenge)) == 1
}
```

## ID Token と JWKS

IDトークンはOIDCの核心であり、標準的なクレームは欠かせない：

```go
func (s *Service) buildIDToken(input OIDCTokenInput, user *User) (string, error) {
    now := time.Now()
    claims := IDTokenClaims{
        Issuer:    s.issuer,
        Subject:   strconv.FormatInt(user.ID, 10),
        Audience:  jwt.ClaimStrings{input.AppID},
        ExpiresAt: jwt.NewNumericDate(now.Add(2 * time.Hour)),
        IssuedAt:  jwt.NewNumericDate(now),
        AuthTime:  jwt.NewNumericDate(input.AuthTime),
        Nonce:     input.Nonce,
        Name:      user.Nickname,
        Picture:   user.Avatar,
        Email:     user.Email,
        Phone:     user.Phone,
    }
    return jwt.NewWithClaims(jwt.SigningMethodRS256, claims).SignedString(s.privKey)
}
```

JWKSのエンドポイントは公開鍵を使用し、ローリング機能もサポートしています：

```go
func (h *OAuthHandler) JWKS(c *gin.Context) {
    set := h.keySvc.PublicKeySet() // 返回当前 + 上一把公钥
    c.JSON(200, gin.H{"keys": set})
}
```

公開鍵のJSON表現は、jwk形式で記述される必要があります（kty/n/e/x5cなどのフィールド）。私は`lestrrat-go/jwx/jwk`を使用してシリアル化を行っています。手動で書き直すことはしていません。

```go
import "github.com/lestrrat-go/jwx/jwk"

func (s *KeyService) PublicKeySet() jwk.Set {
    set := jwk.NewSet()
    for _, k := range s.activeKeys() {
        key, _ := jwk.New(k.PublicKey)
        key.Set(jwk.KeyIDKey, k.Kid)
        key.Set(jwk.AlgorithmKey, "RS256")
        key.Set(jwk.KeyUsageKey, "sig")
        set.AddKey(key)
    }
    return set
}
```

## 省略できない細かな処理

リダイレクトURIは、正確に一致する必要があります。初期段階では、便宜上プレフィスマッチをサポートしていましたが、セキュリティチームからオープンリダイレクトのリスクがあると指摘され、その後、設定内の完全なURLの許可リストに変更されました。クエリパラメータはマッチングには含まれません。

IDトークンのnonceは、必ずそのまま送信する必要があります。クライアントはこれによって防重放を実現します。もしnonceを送信し忘れると、厳格なOIDCクライアントはログインを直接拒否します。

コードは一度限りの使用に適しており、短い有効期限が設定されています。有効期限は60秒で、使用後は自動的に削除されます。また、同じコードが再使用された場合、そのアプリ内の該当ユーザーのすべてのアクティブなトークンは即座に無効化されます。これもOAuth2の安全なビジネス慣行です。

公開鍵は段階的に切り替える。JWT ヘッダーに `kid` を入れ、リソースサーバーは JWKS から取得した公開鍵を `kid` ごとにキャッシュする。新しい秘密鍵で発行するトークンには新しい kid を付け、既存のトークンが失効するまで旧公開鍵も7日間 JWKS に残す。

/userinfo デフォルトでは sub のみを返信します。他の claims については、access token の scope に `profile/email/phone` が含まれているかを確認する必要があります。ユーザー情報を全部吐き出すことはできません。

もう一つの経験としては、自前でJWTのライブラリを作るべきではないということです。私は`golang-jwt/jwt/v5`を使用してJWTの発行を行い、`lestrrat-go/jwx`を使用してJWKの処理を行っています。これらはどちらもコミュニティで主流なライブラリなので、Base64エンコードやJSONのシリアルライズを行う際に境界条件を忘れないようにできます。

## 実装時に見落としやすいプロトコル要件 {#后来}

標準のOAuth2/OIDCを実現するためには、プロトコル内の「MUST/SHOULD」を一つ一つ工程に落とす作業が多く発生します。例えば、PKCE、state/nonce、正確なリダイレクトURI、コードの一回性、JWKSのローリングなどです。改造が完了すると、どの標準OIDCクライアント（NextAuth、Spring Security、Keycloakアダプター）も直接接続できるようになります。飛書/企微という外部のIdPも同じOIDCフラットフォームを利用でき、カスタムプロトコルよりも拡張性がはるかに高いです。このような接続には、一対一の交渉は必要ありません。

> カバー写真：[Strooks-traveller1 / Flickr](https://www.flickr.com/photos/44241312@N08/4059216490) · [CC BY-SA 2.0](https://creativecommons.org/licenses/by-sa/2.0/)
