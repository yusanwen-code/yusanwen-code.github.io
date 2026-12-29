---
title: "Gin ミドルウェアで JWT 認証と MongoDB への非同期ログ保存を実装する"
slug: "post-06"
date: 2023-11-23T10:30:00+08:00
draft: false
image: /images/post-06-cover.jpg
tags: ["Gin", "JWT", "MongoDB"]
categories: ["Go"]
description: "Gin で JWT を検証し、チャネル経由でリクエストログを MongoDB に書き込む。"
---

## 監査ログは一件も落とせない

ペット医療SaaSのB/S版のバックエンドには、統一された認証と監査が必要です。すべてのAPIリクエストにはJWTのチェックが必要であり、ユーザーと病院のコンテキストを抽出する必要があります。また、すべてのリクエストログは保存されるべきであり、リクエストの方法、パス、パラメータ、応答のステータスコード、所要時間、操作者などの情報も必須です。これらの情報は6ヶ月間保存されるべきです。

同期でのログの書き込みは、APIの応答速度を遅らせる可能性があります。ログの構造が複雑で、量も多いため、MySQLに保存したり、アーカイブしたりすると不都合です。そこで、MongoDBを選び、チャネルを通じて非同期で書き込むことにしました。これにより、メインのリクエストがブロッキングされることがありません。

## 認証情報を Context に入れる

JWT ミドルウェアには `golang-jwt/jwt/v5` を使う。`Authorization` ヘッダーからトークンを取り出して署名と有効期限を確認し、ユーザー ID、病院 ID、ロールを `gin.Context` に入れる。後続のハンドラーはそこから直接取り出せる。

```go
type Claims struct {
    UserID   int64  `json:"uid"`
    HospID   int64  `json:"hid"`
    RoleCode string `json:"rol"`
    jwt.RegisteredClaims
}

func JWTAuth(signingKey []byte) gin.HandlerFunc {
    return func(c *gin.Context) {
        tokenStr := c.GetHeader("Authorization")
        if len(tokenStr) > 7 && tokenStr[:7] == "Bearer " {
            tokenStr = tokenStr[7:]
        }
        if tokenStr == "" {
            c.AbortWithStatusJSON(401, gin.H{"code": 401, "msg": "missing token"})
            return
        }

        claims := &Claims{}
        token, err := jwt.ParseWithClaims(tokenStr, claims, func(t *jwt.Token) (interface{}, error) {
            if _, ok := t.Method.(*jwt.SigningMethodHMAC); !ok {
                return nil, fmt.Errorf("unexpected signing method: %v", t.Header["alg"])
            }
            return signingKey, nil
        })
        if err != nil || !token.Valid {
            c.AbortWithStatusJSON(401, gin.H{"code": 401, "msg": "invalid token"})
            return
        }

        c.Set("uid", claims.UserID)
        c.Set("hid", claims.HospID)
        c.Set("rol", claims.RoleCode)
        c.Next()
    }
}
```

チェック時には、署名アルゴリズムも一緒に確認する必要があります。コード内のHMACは、この目的のために使用されています。アルゴリズムの混乱攻撃を防ぐためです。

## チャネルが満杯ならファイルに書く

ログミドルウェアは、`ResponseWriter` パッケージを使用してレスポンスのステータスコードやレスポンスの内容をキャプチャし、バッファ付きチャネルを通じてログをバックエンドのライターに送信します。

ここには、埋め込みデータの報告とは異なる前提があります。埋め込みデータをいくつか失うことは問題ありませんが、監査ログは一つも失ってはいけません。したがって、これも非並行な送信であり、チャネルのフロートタイムの動作は異なります：破棄せず、ローカルファイルに書き込むようにします。

```go
type AccessLog struct {
    TraceID    string        `bson:"trace_id"`
    UserID     int64         `bson:"user_id"`
    HospID     int64         `bson:"hosp_id"`
    Method     string        `bson:"method"`
    Path       string        `bson:"path"`
    Query      string        `bson:"query"`
    ClientIP   string        `bson:"client_ip"`
    StatusCode int           `bson:"status_code"`
    Latency    time.Duration `bson:"latency"`
    ReqSize    int           `bson:"req_size"`
    RespSize   int           `bson:"resp_size"`
    ErrMsg     string        `bson:"err_msg,omitempty"`
    CreatedAt  time.Time     `bson:"created_at"`
}

type bodyWriter struct {
    gin.ResponseWriter
    size int
}

func (w *bodyWriter) Write(b []byte) (int, error) {
    n, err := w.ResponseWriter.Write(b)
    w.size += n
    return n, err
}

func AccessLogMiddleware(logCh chan<- *AccessLog, fallback *os.File) gin.HandlerFunc {
    return func(c *gin.Context) {
        start := time.Now()
        bw := &bodyWriter{ResponseWriter: c.Writer}
        c.Writer = bw

        c.Next()

        entry := &AccessLog{
            TraceID:    c.GetString("trace_id"),
            Method:     c.Request.Method,
            Path:       c.Request.URL.Path,
            Query:      c.Request.URL.RawQuery,
            ClientIP:   c.ClientIP(),
            StatusCode: c.Writer.Status(),
            Latency:    time.Since(start),
            ReqSize:    int(c.Request.ContentLength),
            RespSize:   bw.size,
            CreatedAt:  start,
        }
        if uid, ok := c.Get("uid"); ok {
            entry.UserID = uid.(int64)
        }
        if hid, ok := c.Get("hid"); ok {
            entry.HospID = hid.(int64)
        }
        if len(c.Errors) > 0 {
            entry.ErrMsg = c.Errors.String()
        }

        select {
        case logCh <- entry:
        default:
            // channel 满，降级写本地文件，保证审计日志不丢
            json.NewEncoder(fallback).Encode(entry)
        }
    }
}
```

バックグラウンドのライターがMongoDBを処理する際には、`BulkWrite`を使用しています。

```go
func LogWriter(ctx context.Context, coll *mongo.Collection, ch <-chan *AccessLog) {
    batch := make([]mongo.WriteModel, 0, 200)
    ticker := time.NewTicker(500 * time.Millisecond)
    defer ticker.Stop()

    flush := func() {
        if len(batch) == 0 {
            return
        }
        _, err := coll.BulkWrite(ctx, batch)
        if err != nil {
            log.Printf("mongo bulk write error: %v", err)
        }
        batch = batch[:0]
    }

    for {
        select {
        case e := <-ch:
            m := mongo.NewInsertOneModel().SetDocument(e)
            batch = append(batch, m)
            if len(batch) >= 200 {
                flush()
            }
        case <-ticker.C:
            flush()
        case <-ctx.Done():
            flush()
            return
        }
    }
}
```

## 四つの落とし穴

最初の問題は、リクエスト体です。最初は、`c.Request.Body` を直接読み出してログに記録しましたが、読み終わった後、後続のハンドラで読み取ると空になってしまいます。bodyはストリームなので、一度読み取ると消えてしまいます。そのため、`io.NopCloser` と `bytes.Buffer` を使ってコピーして保存する必要があります。また、大きなbodyは必ず切り取りが必要で、最初の1KBだけを記録するようにします。そうでなければ、ログのサイズが急速に増大してしまいます。

二つ目は、機密フィールドの管理です。パスワード、身分証明書、電話番号などの情報は、ログに明らかに記載してはいけません。私は、serialization前に、`password`、`id_card`、`phone`というフィールドに対してマスキング処理を行っています。この処理は、データが入力される前に行う必要があります。データがデータベースに入力された後に修正するのは遅すぎますし、コンプライアンスにも合致しません。

第三に、MongoDBの書き込みの遅延があります。BulkWriteでは、200件のデータを一括で書き込む場合、通常は遅延は安定しています。しかし、複製セットでプライマリとレプリカの切り替えが発生した場合、書き込みが一時的に失敗することがあります。flushが失敗した場合は、そのバッチデータをローカルファイルに書き戻し、補充タスクが定期的に再実行され、監査データが最終的に失われないようにします。

第四に、JWTの取消処理があります。JWTはステートレス型のシステムであり、トークンが有効期限切れになる前には、自動的に無効化することはできません。私たちはRedisにブラックリストを保持しています。ログアウトしたり、パスワードを変更する際に、jtiをそのリストに追加し、TTLを残りの有効期限として設定します。ただし、これには各リクエストごとにRedisのクエリが1回増えるという欠点がありますが、私はそれが価値があると思います。

## 再利用するときにも残した工夫 {#后来}

これら2つのミドルウェアは、私のすべてのGo Webプロジェクトの基本コンポーネントとなりました。振り返ってみると、主要な処理はそれほど難しくないのですが、問題はあらゆる側面にあります。読み終わったデータを適切に保存する必要があり、ログは非同期で送信されるものの、失われてはいけません。トークンは有効期限がある必要があり、機密なフィールドはアクセスポイントで暗号化される必要があります。これらの側面の処理が適切に行われている場合にのみ、本当に使えると言えます。

> カバー写真：[Tawheed Manzoor / Flickr](https://www.flickr.com/photos/11309626@N02/2309847575) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
