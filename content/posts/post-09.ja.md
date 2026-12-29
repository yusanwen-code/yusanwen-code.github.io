---
title: "RSA と SHA を使った OpenAPI の署名検証"
slug: "post-09"
date: 2024-01-09T10:30:00+08:00
draft: false
image: /images/post-09-cover.jpg
tags: ["RSA", "署名", "OpenAPI"]
categories: ["セキュリティ"]
description: "決済基盤の OpenAPI で署名の検証とリプレイ対策を実装する。"
---

## RSA を選んだ理由と HMAC との違い

加盟店のサーバーは、私たちの注文処理、照会、返金の機能を利用する必要があります。セキュリティは最も重要な要素です。セッションを利用することはできず、またAppSecretをネットワーク上で露わにすることもできません。私はWeChat PayやAlipayの署名メカニズムを参考にし、最終的にRSA非対称署名とSHA256のアドレス付き文字列を採用しました。また、タイムスタンプとランダムな文字列を使用して重複を防ぎます。

なぜHMACを全て使用しないのでしょうか？HMACは対称的な仕組みであり、プラットフォーム側も加盟店の秘密鍵を握っています。もしプラットフォーム側で情報が漏洩した場合、加盟店は自分の無実を証明することができません。一方、RSAを使用する場合はこの問題はありません。加盟店の秘密鍵は加盟店自身が管理し、プラットフォーム側は公開鍵のみを保存します。誰が送信したか、変更が加えられたかどうか、署名検証の際には責任の範囲が明確になります。

## 署名対象の文字列の組み立て方

署名列の構造規則は、私たちが厳格に定めました：

1. すべての非空なビジネスパラメータをASCII順に並べ替えます（`sign`、`sign_type`、`sign_version`は含まれません）。
2. `key1=value1&key2=value2` という形式に連結します。
3. 末尾に、アップルドクテムのSHA256アドレスを追記します（JSON形式の原文であり、フィールドの順序は変わりません）。
4. 加盟店の秘密鍵をSHA256WithRSA署名し、Base64エンコードした後、`X-Sign`ヘッダーに格納します。
5. 同時に、`X-App-Id`、`X-Timestamp`（秒）、`X-Nonce`を指定する必要があります。

このように特定されるのは意図的なことです。署名の列は、各加盟店が独自に行動することを最も恐れています。パラメータの順序が少し変わってしまったり、大文字と小文字の違いが少しあると、署名の検証は永遠に通過できなくなります。また、どちらの問題かも判明できません。

構造ロジックは、純粋な関数として直接記述し、プラットフォームとSDKで共有されます。

```go
func BuildSignString(query url.Values, body []byte) string {
    keys := make([]string, 0, len(query))
    for k := range query {
        if k == "sign" || k == "sign_type" {
            continue
        }
        if v := query.Get(k); v != "" {
            keys = append(keys, k)
        }
    }
    sort.Strings(keys)

    var buf strings.Builder
    for i, k := range keys {
        if i > 0 {
            buf.WriteByte('&')
        }
        buf.WriteString(k)
        buf.WriteByte('=')
        buf.WriteString(query.Get(k))
    }
    sum := sha256.Sum256(body)
    buf.WriteString("&body_sha256=")
    buf.WriteString(hex.EncodeToString(sum[:]))
    return buf.String()
}
```

## 署名を検証する四つの手順

プラットフォームでのチェックは4つの項目です：AppIdの存在性、タイムスタンプが5分間の範囲内にあるか、NonceがRedisに登録されていないか（重放防止のため）、署名が有効かどうかです。

この検証機能は、GinのOpenAPIのルートグループに登録されており、ミドルウェアです。

```go
func RSAVerifyMiddleware(appDao dao.AppDAO, rdb *redis.Client) gin.HandlerFunc {
    return func(c *gin.Context) {
        appID := c.GetHeader("X-App-Id")
        timestamp := c.GetHeader("X-Timestamp")
        nonce := c.GetHeader("X-Nonce")
        sign := c.GetHeader("X-Sign")

        if appID == "" || timestamp == "" || nonce == "" || sign == "" {
            c.AbortWithStatusJSON(401, gin.H{"code": "MISSING_AUTH_HEADERS"})
            return
        }
        ts, err := strconv.ParseInt(timestamp, 10, 64)
        if err != nil || math.Abs(float64(time.Now().Unix()-ts)) > 300 {
            c.AbortWithStatusJSON(401, gin.H{"code": "TIMESTAMP_EXPIRED"})
            return
        }
        nonceKey := "openapi:nonce:" + appID + ":" + nonce
        if ok, _ := rdb.SetNX(c, nonceKey, 1, 10*time.Minute).Result(); !ok {
            c.AbortWithStatusJSON(401, gin.H{"code": "REPLAY_DETECTED"})
            return
        }

        app, err := appDao.FindByAppID(c, appID)
        if err != nil || app.Status != "ACTIVE" {
            c.AbortWithStatusJSON(401, gin.H{"code": "APP_NOT_FOUND"})
            return
        }
        body, _ := c.GetRawData()
        c.Request.Body = io.NopCloser(bytes.NewBuffer(body)) // 回放给后续 handler
        signStr := BuildSignString(c.Request.URL.Query(), body)

        pub, err := parseRSAPublicKey(app.PublicKey)
        if err != nil {
            c.AbortWithStatusJSON(401, gin.H{"code": "INVALID_PUBKEY"})
            return
        }
        hashed := sha256.Sum256([]byte(signStr))
        sig, _ := base64.StdEncoding.DecodeString(sign)
        if err := rsa.VerifyPKCS1v15(pub, crypto.SHA256, hashed[:], sig); err != nil {
            c.AbortWithStatusJSON(401, gin.H{"code": "SIGN_INVALID"})
            return
        }
        c.Set("app", app)
        c.Next()
    }
}
```

`GetRawData` の後には、`io.NopCloser`を使ってそのデータを元に戻すことを忘れないでください。そうでなければ、後の`ShouldBindJSON`呼び出しでは空のデータが読み取られることになります。これは、私が初めて遭遇した問題です。

## 四つのトレードオフ

第一に、GETリクエストのボディ処理についてです。GETリクエストにはボディがないため、`body_sha256`というフィールドは、そのまま空の文字列のSHA256を代入するものとします（つまり`e3b0c442...`）。このフィールドを省略しないようにします。署名の構造は安定しており、SDKでは2つの異なるバージョンを作成する必要がありません。

第二に、Nonceの保存コストです。Redisでは10分間の期間にわたってNonceを保存しますが、実際にはAppIdによって隔離されるため、単一加盟店のQPSはそれほど高くありません。10分後に自動的に回収されるため、スライドウィンドウやブロンズフィルターを導入する必要はありません。

三つ目は鍵のローテーションだ。App テーブルに `public_key` と `public_key_prev` を用意した。更新時には新しい公開鍵を主フィールドに、古い公開鍵を prev に移し、ミドルウェアは両方で検証を試みる。加盟店に24時間の移行期間を設け、一斉切り替えによる検証エラーを防いだ。

第四に、ボディを暗号化するかどうかです。プラットフォームは既に全リンクでHTTPSを採用しており、署名自体は改ざんされないようになっています。ただし、リクエスト体の暗号化は行われておらず、銀行カード番号などの機密フィールドのみが、ビジネス層で個別にフィールドレベルで暗号化されています。これにより、すべての加盟店に追加のコストがかかってしまい、それは得策ではありません。

## 本番導入後

オンラインにアクセスして以来、署名に関するセキュリティ問題は発生していません。振り返ってみると、このメカニズムが機能しているのは、ルールが厳格であり、境界が明確だからです。誰が送信したか、変更があったか、再送信されているか、これらすべてを検証することができます。マーチャンズの接続に関する文書では、Java、Python、Goの3種類のSDK例を提供しています。文書を作成するのに費やした時間は、その後の調整にかかる時間よりもずっと少なかったです。

> カバー写真：[Simon A. Eugster / Wikimedia Commons](https://commons.wikimedia.org/w/index.php?curid=52421294) · [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/)
