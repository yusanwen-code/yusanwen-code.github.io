---
title: "Jaeger でマイクロサービスの障害を追った事例"
slug: "post-51"
date: 2025-10-26T10:30:00+08:00
draft: false
image: /images/post-51-cover.jpg
tags: ["Jaeger", "障害調査", "分散トレーシング"]
categories: ["可観測性"]
description: "動物病院向け SaaS で5秒の遅延が発生した原因を Jaeger で突き止めた。"
---

## カルテの保存に時々5秒かかる

あるSaaS企業の時代に、私たちはペット医療のSaaSシステムをfasthttp C/Sアーキテクチャからgo-zero B/Sアーキテクチャに移行しました。サービスは10以上のgRPCマイクロサービスに分割され、Jaegerを使用して分散リレーショナルトレーシングが実施されました。

オンライン後に病院側からのフィードバック：病歴の保存に5秒以上かかることがあります。特に繁忙期にはその傾向が顕著で、また、その問題が安定して再現されることもありません。ログは様々なサービスに分散しており、Nginxのアクセスログだけを見ても、どのステップで問題が発生しているかを判断することはできません。

## 経由するたびに span を残す

埋め付けの処理は OpenTelemetry SDKを使用して一元的に行います。gRPCのユニカルインテプレータはサーバー側で自動的にスパンを作成し、クライアントのインテプレータがトレースのコンテキストをそのまま送信する役割を担います。Jaeger Collectorはスパンを収集した後、それをESバックエンドに書き込み、Jaeger UIでは操作や所要時間に基づいてフィルタリングされます。

重要なステップは、DBクエリ、Redis呼び出し、外部のAI画像判読インターフェースをすべてサブスパンにまとめることです。そうすることで、滝のようなグラフが各ステップの実行時間を正確に反映できるようになります。

## 計測コード

TracerProviderの初期化を行い、サンプリング率を10%に設定します：

```go
func InitTracer(ctx context.Context, serviceName, endpoint string) (*sdktrace.TracerProvider, error) {
    conn, err := grpc.DialContext(ctx, endpoint,
        grpc.WithTransportCredentials(insecure.NewCredentials()),
    )
    if err != nil {
        return nil, err
    }
    exp, err := otlptracegrpc.New(ctx, otlptracegrpc.WithGRPCConn(conn))
    if err != nil {
        return nil, err
    }
    tp := sdktrace.NewTracerProvider(
        sdktrace.WithBatcher(exp),
        sdktrace.WithResource(resource.NewWithAttributes(
            semconv.SchemaURL,
            semconv.ServiceName(serviceName),
        )),
        sdktrace.WithSampler(
            sdktrace.ParentBased(sdktrace.TraceIDRatioBased(0.1)),
        ),
    )
    otel.SetTracerProvider(tp)
    return tp, nil
}
```

gRPCサーバー側のインターセプター。エラーが発生した場合、その情報をスパンに記録します：

```go
func TracingInterceptor(ctx context.Context, req any,
    info *grpc.UnaryServerInfo, handler grpc.UnaryHandler) (any, error) {
    tracer := otel.Tracer("grpc-server")
    ctx, span := tracer.Start(ctx, info.FullMethod)
    defer span.End()
    resp, err := handler(ctx, req)
    if err != nil {
        span.RecordError(err)
        span.SetStatus(codes.Error, err.Error())
    }
    return resp, err
}
```

DB クエリもスパンに表示されるため、滝のようなグラフで、データがアップロードされるたびにそれを見ることができます。

```go
ctx, span := tracer.Start(ctx, "db.patient.save")
defer span.End()
err := db.WithContext(ctx).Create(&patient).Error
```

## 一般的な遅延を除外して minDuration=3s で原因を探す

その5秒間の遅延については、Jaeger UIで`minDuration=3s`を使ってフィルタリングし、3秒を超えるすべてのトレースを抽出しました。その原因は、基本的には滝のようなグラフに表れています。

病歴の保存に関わるリンクは、AI画像判読サービスを同期して呼び出します。このサービスがコールドスタート時にモデルを読み込むのに4秒以上かかりますが、フロントエンドでは結果の同期が行われます。解決策として、AIの呼び出しを非同期のロードとコールバック通知に変更することで、P99の性能が数ミリ秒にまで改善されます。

## その他の注意点

第一に、サンプリングレートは一律に設定すべきではありません。ログインや支払いなどの核心的な処理には100％のサンプリング率を使用し（span属性を使ってマークします）、通常のクエリには10％のサンプリング率を使用します。そうでなければ、Jaegerのバックエンドは耐えられません。

第二に、コンテキストの透過的な処理が問題となっています。go-zeroでは、いくつかのカスタムgoroutineでコンテキストが渡されず、トレースが直接切断されてしまいます。私たちは、すべての非同期タスクが明示的にコンテキストを受け取ることを規定しています。Kafka/RabbitMQ間での処理では、`otel.GetTextMapPropagator().Inject`を使用して、メッセージヘッダーにキャリアを埋め込みます。

第三に、スパンが多いほど良いというわけではありません。forループ内の各SQLごとにスパンを設定すると、UIが卡死する可能性があります。バッチ操作では、1つの集約スパンだけを使用するべきです。

第四に、大きなオブジェクトを「span」属性に格納しないでください。リクエスト体には要約とIDのみを記録してください。そうでなければ、Jaegerの検索処理が非常に遅くなります。

## 遅いリクエストを一件調べる {#后来}

その後、サービス間のリクエストが遅くなると、私は通常、Jaegerを開いて、最も時間がかかるスパンを見つけます。その後、そのスパンのトレースIDを使って、対応するサービスのログを調べます。

> カバー写真：[somegeekintn / Flickr](https://www.flickr.com/photos/66335021@N00/3709203268) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
