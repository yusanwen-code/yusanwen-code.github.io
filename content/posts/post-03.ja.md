---
title: "Jaeger でリクエストを追う。gRPC から HTTP へのコンテキスト伝播"
slug: "post-03"
date: 2023-10-07T10:30:00+08:00
draft: false
image: /images/post-03-cover.jpg
tags: ["Jaeger", "分散トレーシング", "OpenTracing"]
categories: ["可観測性"]
description: "Jaeger を導入し、異なるプロトコルをまたいでリクエストを追跡する。"
---

## エンジニア3人で調査に2時間

ペット医療のSaaSをマイクロサービスに分割した後、登録リクエストのチェックには、APIゲートウェイ、clinic-rpc、payment-rpc、inventory-rpcの4つのサービスを横断して調査する必要があります。最初は問題が発生した時、ログを通じて時間軌跡を辿るしかありませんでした。各サービスは自分のrequestIdを出力しますが、リクエストがgRPCを通じて呼び出されると、requestIdが途切れ、正確に連携できなくなりました。

ある時、オンラインで問題が発生しました。「登録後、料金の引き落としに失敗した」ということで、3人のエンジニアが2時間かけてログを調べ、その原因が inventory-rpc のタイムアウトによって発生したリトリーテーションの失敗だと特定しました。こんな小さな問題が発生したので、全リンク追跡を導入する必要がありました。選択したツールは Jaeger でした。なぜなら、それは OpenTracing 標準と互換性があり、go-zero にも内蔵されているサポートがあるからです。

## traceId の伝播

核心的なアプローチは一言で表せます：入力層でtraceIdを生成し、HTTPヘッダーやgRPCメタデータを通じて一連の処理を行います。各サービスがリクエストを処理する際には、コンテキストからSpanContextを取得し、サブスパンを作成してJaeger Agentに報告します。

go-zeroには`trace`パッケージが搭載されているため、API層でJaegerの報告アドレスを設定するだけで自動的に注入されます：

```yaml
# api/etc/clinic-api.yaml
Name: clinic-api
Host: 0.0.0.0
Port: 8888
Telemetry:
  Name: clinic-api
  Endpoint: http://jaeger-agent:14268/api/traces
  Sampler: 1.0
  Batcher: jaeger
```

しかし、go-zeroに内蔵されているトレースは、自動的に生成されたgRPCクライアントのみをカバーします。一部の接続は`grpc.Dial`を使用して直接作成されるため、その場合は手動でインタラプターを追加する必要があります。サーバー側のインタラプターは、incoming contextからSpanContextを抽出し、サーバー側のSpanを作成する役割を担います。

```go
func UnaryServerInterceptor(tracer opentracing.Tracer) grpc.UnaryServerInterceptor {
    return func(ctx context.Context, req interface{},
        info *grpc.UnaryServerInfo, handler grpc.UnaryHandler) (interface{}, error) {

        md, ok := metadata.FromIncomingContext(ctx)
        var spanCtx opentracing.SpanContext
        if ok {
            // 从 gRPC metadata 的 uber-trace-id 提取
            if carriers, ok := md["uber-trace-id"]; ok && len(carriers) > 0 {
                textMap := opentracing.TextMapCarrier{"uber-trace-id": carriers[0]}
                spanCtx, _ = tracer.Extract(opentracing.TextMap, textMap)
            }
        }

        span := tracer.StartSpan(
            info.FullMethod,
            ext.RPCServerOption(spanCtx),
        )
        defer span.Finish()

        ctx = opentracing.ContextWithSpan(ctx, span)
        resp, err := handler(ctx, req)
        if err != nil {
            ext.Error.Set(span, true)
            span.LogKV("event", "error", "message", err.Error())
        }
        return resp, err
    }
}
```

クライアントのインターセプターが逆に動作し、現在のSpanContextをoutgoingメタデータに注入します：

```go
func UnaryClientInterceptor(tracer opentracing.Tracer) grpc.UnaryClientInterceptor {
    return func(ctx context.Context, method string,
        req, reply interface{}, cc *grpc.ClientConn,
        invoker grpc.UnaryInvoker, opts ...grpc.CallOption) error {

        span, ctx := opentracing.StartSpanFromContext(ctx, method)
        defer span.Finish()

        md, _ := metadata.FromOutgoingContext(ctx)
        if md == nil {
            md = metadata.New(nil)
        }
        carrier := opentracing.TextMapCarrier{}
        _ = tracer.Inject(span.Context(), opentracing.TextMap, carrier)
        for k, v := range carrier {
            md.Set(k, v)
        }
        ctx = metadata.NewOutgoingContext(ctx, md)
        return invoker(ctx, method, req, reply, cc, opts...)
    }
}
```

HTTP層では、Ginゲートウェアにミドルウェアを追加し、リクエストヘッダから`Uber-Trace-Id`を取得します。もしその情報がなければ、新しいスパンを作成します。

```go
func TracingMiddleware(tracer opentracing.Tracer) gin.HandlerFunc {
    return func(c *gin.Context) {
        spanCtx, _ := tracer.Extract(
            opentracing.HTTPHeaders,
            opentracing.HTTPHeadersCarrier(c.Request.Header),
        )
        span := tracer.StartSpan(
            c.Request.URL.Path,
            ext.RPCServerOption(spanCtx),
        )
        defer span.Finish()

        ctx := opentracing.ContextWithSpan(c.Request.Context(), span)
        c.Request = c.Request.WithContext(ctx)
        c.Next()
    }
}
```

## トレースが途切れた場所

最初の断点は、非同期のgoroutineに関するものです。一部のロジックはgoroutineで非同期に処理されるため、`context.Background()`を直接使用すると、スパン連鎖が途切れます。私たちのルールでは、非同期のタスクは親コンテキストから派生する必要がありますが、直接親のコンテキストを使用することはできません。なぜなら、親のコンテキストはHTTPのリターン後にキャンセルされるからです。私は`detachContext`というクラスを定義しました。これはトレース情報のみを保持し、キャンセルシグナルは継承しないようにしています。

二つ目はサンプリング率だ。本番ですべてのリクエストを記録すると、Jaeger のバックエンドにもネットワークにも負荷がかかる。通常は10%に下げ、エラー時だけ100%記録するようにした。インターセプターで err != nil の場合に `sampling.priority=1` を設定する。

第三に、B3とJaegerの生のヘッダーとの互換性があります。旧バージンのIstio sidecarではB3ヘッダー（`X-B3-TraceId`）が使用されていましたが、私たちのアプリケーション層では`uber-trace-id`が使用されていました。これにより、両者が連携できなくなっていました。今回、`W3C TraceContext`（`traceparent`ヘッダー）に統一することでこの問題が解決されました。これは将来の標準的な方向性でもあります。

## 導入する価値はあったか

全リンク追跡の価値は、通常の状態ではなく、障害が発生した時に発揮されます。それは、サービス間の「ブラックボックス」を可視化された呼び出しチェーンに変えるのです。重要なのは、コンテキストの伝達が途切れないようにすることです。HTTPエントリープラットフォーム、gRPCの双方向通信、非同期のgoroutineなど、すべてをカバーする必要があります。これらの問題を解決した後、ペット医療のSaaSシステムでサービス間の障害を調査する平均時間は、数時間単位から数分単位に短縮されました。

> カバー写真：[dolbinator1000 / Flickr](https://www.flickr.com/photos/126654539@N08/16164233084) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
