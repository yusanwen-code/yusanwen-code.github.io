---
title: "WeChat、WeCom、Feishu の OAuth ログインとアカウント連携"
slug: "post-23"
date: 2024-08-15T10:30:00+08:00
draft: false
image: /images/post-23-cover.jpg
tags: ["OAuth", "WeChatログイン", "Feishu"]
categories: ["認証"]
description: "三つのプラットフォームで OAuth ログインとアカウント連携の処理を共通化する。"
---

## 三つのフロー、それぞれの癖

共通認証基盤では、アカウントとパスワードの他に、微信、企業微信、飛書の一括ログイン機能も必要です。また、同じ人物が複数の第三者アカウントを同じアカウントに紐結ぶことができるようにする必要があります。

問題は、三つのプラットフォームのOAuthプロセスは似ているように見えるが、詳細や仕組みは全く異なることです。微信のウェブページ認証では、codeを使ってaccess_tokenを取得し、その後unionidを使用します。企業微信では、corpidとagentidが必要であり、useridは企業内で一意です。飛書では、標準的なOIDCスタイルが採用されており、さらにuser_infoに関するエンドポイントも存在します。

もし、あるプラットフォームが独自のコールバックを実装する場合、メンテナンスコストが負担できないでしょう。ですから、まず目標を定めます：統一されたProviderインターフェースを抽象化し、プラットフォーム側はそのインターフェースのみを実装するようにします。これにより、ビジネス層はその違いに気づかないことになります。

## 三つのプラットフォームを一つのインターフェースにまとめる

そのインターフェースには2つのメソッドがあります：AuthURLはジャンプするアドレスを生成する機能、Exchangeはコードを使ってアイデンティティ情報を交換する機能です。返される情報には、プラットフォームの種類、OpenID、UnionID、ニックネーム、アバターなどが含まれています。

アカウントの紐結び関係は user_identities テーブルに記録されており、user_id、provider、provider_uid の組み合わせは一意です。ログイン時には provider と uid を基にこのテーブルを検索します。データが見つかった場合は、直接 JWTを発行します。データが見つからないが、現在ログイン中の場合は、紐結びのプロセスに進みます。アカウントが全くない場合は、自動的に登録し、アカウントを紐結びします。

stateをRedisに5分間保存します。キーはランダムに生成され、値にはredirect_uriや操作の種類（ログインかbindか）が含まれます。これによりCSRFの防止が可能となり、コールバック時にはコンテキストを再び取得できます。

```go
type Identity struct {
    Provider  string
    OpenID    string
    UnionID   string
    Nickname  string
    AvatarURL string
}

type IdentityProvider interface {
    AuthURL(state string) string
    Exchange(ctx context.Context, code string) (*Identity, error)
}

type OAuthHandler struct {
    db        *gorm.DB
    rdb       *redis.Client
    providers map[string]IdentityProvider
    sf        *Snowflake
}

func (h *OAuthHandler) Callback(c *gin.Context) {
    state := c.Query("state")
    code := c.Query("code")

    metaStr, err := h.rdb.Get(c.Request.Context(), "oauth:state:"+state).Result()
    if err != nil {
        c.JSON(400, gin.H{"msg": "invalid or expired state"})
        return
    }
    h.rdb.Del(c.Request.Context(), "oauth:state:"+state)

    var meta struct {
        Provider   string `json:"provider"`
        Redirect   string `json:"redirect"`
        Action     string `json:"action"`
        BindUserID int64  `json:"bind_user_id"`
    }
    json.Unmarshal([]byte(metaStr), &meta)

    p := h.providers[meta.Provider]
    ident, err := p.Exchange(c.Request.Context(), code)
    if err != nil {
        c.JSON(502, gin.H{"msg": "exchange failed"})
        return
    }

    var bind UserIdentity
    err = h.db.Where("provider = ? AND provider_uid = ?",
        ident.Provider, ident.OpenID).First(&bind).Error

    switch meta.Action {
    case "login":
        if errors.Is(err, gorm.ErrRecordNotFound) {
            uid, err := h.sf.NextID()
            if err != nil {
                c.JSON(500, gin.H{"msg": "id gen failed"})
                return
            }
            h.db.Create(&User{ID: uid, Nickname: ident.Nickname, Avatar: ident.AvatarURL})
            h.db.Create(&UserIdentity{
                UserID: uid, Provider: ident.Provider,
                ProviderUID: ident.OpenID, UnionID: ident.UnionID,
            })
            issueJWTAndRedirect(c, uid, meta.Redirect)
            return
        }
        issueJWTAndRedirect(c, bind.UserID, meta.Redirect)
    case "bind":
        h.db.Create(&UserIdentity{
            UserID: meta.BindUserID, Provider: ident.Provider,
            ProviderUID: ident.OpenID, UnionID: ident.UnionID,
        })
        c.Redirect(302, meta.Redirect)
    }
}
```

飛書プロバイダーのExchangeは、大まかに以下のようになります：

```go
func (p *FeishuProvider) Exchange(ctx context.Context, code string) (*Identity, error) {
    resp, err := http.PostForm(p.TokenURL, url.Values{
        "app_id": {p.AppID}, "app_secret": {p.AppSecret},
        "grant_type": {"authorization_code"}, "code": {code},
    })
    // 解析 access_token，再请求 /open-apis/authen/v1/user_info
    // 略
}
```

## プラットフォーム別の注意点

微信のunionidは、オープンプラットフォームで同じユーザー名のアプリケーションに登録した場合にのみ表示されます。ウェブサイトでの認証では、unionidは別途取得できません。最初はopenidで十分だと思っていましたが、実際には同じユーザー名で公式アカウントとプラットフォームアプリケーションの間で一致しなかったため、unionidの仕組みを追加しました。

企業微信のユーザIDは、企業管理者がインポートしたものです。OAuthで取得したユーザIDが、共通認証基盤に記録されている携帯電話番号と必ずしも一致するわけではありません。手動でバインドする必要があります。

自動登録の体験は良いですが、副作用として、たくさんの空のアカウントが存在します。その後、以下のポリシーが追加されました：同じ携帯番号で既にアカウントがある場合、ログイン後にバインドするように提示され、直接新しいアカウントを作成することはありません。

状態は一度に処理されなければならず、コールバック中に即座にDelする必要があります。重放を防ぐために、Redisにのみ保存し、データベースには書き込みません。5分後に自動的に削除されます。

最後に、トークンの細かい管理についてです。Feishuのapp_access_tokenとuser_access_tokenは別物ですので、間違えないようにしてください。企業微信のaccess_tokenには有効期限と使用回数の制限があり、キャッシュ処理が必要です。

## OAuth の接続先を追加する {#后来}

3つのプラットフォームが1つのProvider APIを受け入れた後、DingTalkやカスタムのOIDCアプリケーションを接続することで、2つの方法でシステムを導入できます。アカウントを結びつける核心は、user_identitiesという関係テーブルとstateメカニズムです。残りの作業は、各社のドキュメントの詳細に沿って、忍耐を持って行う必要があります。

> カバー写真：[_Franck Michel_ / Flickr](https://www.flickr.com/photos/33634811@N07/29928732713) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
