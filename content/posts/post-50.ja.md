---
title: "Zap と ELK で Go サービスの構造化ログを管理する"
slug: "post-50"
date: 2025-10-11T10:30:00+08:00
draft: false
image: /images/post-50-cover.jpg
tags: ["Zap", "ELK", "ログ"]
categories: ["可観測性"]
description: "共通認証基盤や決済サービスで Zap と ELK を使って構造化ログを導入した。"
---

## 一つのリクエストが何十もの Pod を通る

以前、私はいくつかのGoサービスを主導していました：共通認証基盤、共通決済プラットフォーム、ナレッジベースのQ&Aサービスです。初期には、標準の`log`パッケージを使用してテキストログを記録し、サービス間ではgRPCを利用していました。一つのリクエストに問題が発生した場合、数十個のPodのログを調べてgrepする必要があり、trace_idが一致しないこともよくありました。そのため、問題の特定や解決が非常に困難でした。

その後、私たちは Zap と ELK を統合した、構造化されたログシステムに移行することを決意しました。

## ログ一件が届くまで

大きな流れは以下の通りです：Zapは`NewProduction`のJSONエンコーダを使用して構造化されたログを出力し、統一してstdoutに記録します。Filebeatはデータの収集を担当し、Logstashで処理した後、Elasticsearchに書き込みます。問題を調査する際には、Kibana内でtrace_idによって集約してクエリを行います。

trace_id、request_id、tenant_id といったフィールドは、`context.Context` を通じて注入されます。Gin のミドルウェアは HTTP の入門時に trace_id を生成するか、または直接メタデータから取得してロガーに渡します。gRPC のインターセプターはメタデータから trace_id を取得し、それをロガーに渡します。これにより、プロセス間を超えてもデータが失われません。

ナレッジベースのQ&Aサービスのストリームインターフェースには、セッションIDのフィールドが追加されています。特定の会話を再現する場合は、そのIDを使って直接フィルタリングすることができます。

## Logger の初期化

2種類の構成で生産および開発を行います。生産時のサンプリング：

```go
func NewLogger(env string) *zap.Logger {
    var cfg zap.Config
    if env == "production" {
        cfg = zap.NewProductionConfig()
        cfg.EncoderConfig.TimeKey = "ts"
        cfg.EncoderConfig.EncodeTime = zapcore.ISO8601TimeEncoder
        cfg.Sampling = &zap.SamplingConfig{
            Initial:    100,
            Thereafter: 100,
        }
    } else {
        cfg = zap.NewDevelopmentConfig()
        cfg.EncoderConfig.EncodeLevel = zapcore.CapitalColorLevelEncoder
    }
    lg, err := cfg.Build(zap.AddCallerSkip(1))
    if err != nil {
        panic(err)
    }
    return lg
}
```

## trace_id はどこから来るのか

Ginのミドルウェアは、trace_idをcontextに埋め込み、アクセスログを記録します。

```go
const TraceIDHeader = "X-Trace-Id"

func AccessLog(lg *zap.Logger) gin.HandlerFunc {
    return func(c *gin.Context) {
        start := time.Now()
        tid := c.GetHeader(TraceIDHeader)
        if tid == "" {
            tid = uuid.NewString()
        }
        c.Writer.Header().Set(TraceIDHeader, tid)
        c.Set("logger", lg.With(
            zap.String("trace_id", tid),
            zap.String("path", c.Request.URL.Path),
        ))
        c.Next()
        lg.Info("http.access",
            zap.String("trace_id", tid),
            zap.Int("status", c.Writer.Status()),
            zap.Duration("latency", time.Since(start)),
            zap.String("client_ip", c.ClientIP()),
        )
    }
}
```

ビジネスコード内で、helperを通じてフィールドを持つロガーを取得します：

```go
type ctxKey struct{}

func FromContext(ctx context.Context) *zap.Logger {
    if l, ok := ctx.Value(ctxKey{}).(*zap.Logger); ok {
        return l
    }
    return zap.L()
}
```

gRPCサーバーのインターセプターは、メタデータからトレースIDを透過的に取得し、プロセス間での連携を保証します。実現方法は上記と同様ですが、ここでは詳細は省略します。

## 五つの落とし穴

一つ目はロガーの選定だ。`SugaredLogger` は型付きの `Logger` より約3割遅い。ナレッジベースの質問応答で出力をストリーミングするような高頻度の経路には `Logger` を使い、Sugared はスクリプトと起動時に限った。

第二に、本番環境では必ずサンプリングを実施する必要があります。これは少し逆に感じるかもしれませんが、ログシステム自体もログによって破壊される可能性があります。下流での障害によって引き起こされるエラーの嵐は、ESを破壊するに足りるほどです。`Initial`と`Thereafter`は、サービスの実際のQPSに基づいて調整されます。

第三に、データの匿名化は必須事項です。AppSecret、RSAの秘密鍵、Authorizationヘッダーなどは、そのまま表示することは禁止されています。共通認証基盤では、データの匿名化に関するハックを設定しており、`password`、`secret`、`token`といったフィールドについては統一されたマスク処理が行われています。

第四に、データ収集にはFilebeatを使用してください。アプリケーションが直接ESに接続するのではなく、Podが再起動してもバッファログが失われないようにします。これにより、より安定した運用が可能になります。また、multilineを設定し、panicスタックを一つのファイルにまとめることを忘れないでください。

第五に、ログのレベルを動的に調整できるようにする必要があります。`zap.AtomicLevel`をコンフィギレーションセンターと連携させることで、オンラインで問題が発生した場合に、特定のサービスを一時的にDEBUGレベルに変更することができ、バージョンをリリースする必要がありません。

## ログ導入後の調査手順 {#后来}

このシステムが構築された後、最も明確にわかる変化は、障害の検出速度の向上です。共通認証基盤のサービス間のログイン問題は、数分から数分単位にまで短縮されました。振り返ってみると、構造化ログの難点はログライブラリの変更にあるのではなく、二つの点にあります：フィールドの規格化（trace_id、error、latency、biz_code）と、上流および下流へのデータの直接送信です。簡単に言えば、Zapが「どのように、何を検出するか」を決め、ELKが「どこで検索するか」を解決します。

> カバー写真：[dfulmer / Flickr](https://www.flickr.com/photos/28376044@N00/4350618884) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
