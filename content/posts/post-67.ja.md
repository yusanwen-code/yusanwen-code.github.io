---
title: "Go と Python を併用するとき、gRPC と HTTP のどちらを選ぶか"
slug: "post-67"
date: 2026-07-03T10:30:00+08:00
draft: false
image: /images/post-67-cover.jpg
tags: ["Go", "Python", "gRPC"]
categories: ["アーキテクチャ"]
description: "データセット管理サービスと Alchemy Furnace で Go と Python をどう接続したか。"
---

## 異なる言語の併用は日常的

AIアプリケーションにおいて、GoとPythonの併用は非常に一般的です。Goを使ってゲートウェアや並行処理、ビジネスアプリケーションのAPIを実装し、Pythonを使ってモデル推理やベクトル計算、ドキュメント解析を行います。データセット管理サービスでは、Go（Hertz）を使って接続処理やタスクの配布を行い、eino + pondを使って高並行なドキュメント解析やベクトル化処理を行います。Alchemy-furnaceでは、Go（Gin + GORM）を使ってゲートウェアを実装し、Python（FastAPI）を使って合成エンジンを構築しています。

どのようにして両側が通信を行うか、これは毎回答えなければならない問題です。選択肢は3つあります：gRPC、HTTP/JSON、メッセージキュー。MQは非同期な解凍には有効ですが、議論の的は同期呼び出し方、つまりgRPCかHTTPかという点です。

二つのプロジェクトに携わったことがありますが、結論としては、シーンに応じて分けるべきだと思います。

## 内部の高頻度な通信には gRPC

データセット管理サービス内では、GoスケーラーがドキュメントのシャーティングをPythonワーカーに配布します。一つのバッチには数百個のシャーティングが含まれ、各シャーティングには構造化された解析結果（段落、テーブル、ベクトル）が送り返されます。このような、内部で頻繁に処理される、強い型を持つ、遅延に敏感なシーンでは、gRPCの利点が明らかです：Protocol Buffersの契約が明確で、ストリーム送信がシャーティングの送り返しをサポートし、複数の接続を再利用することで、繰り返しのハンドシェイクを省くことができます。

```protobuf
service ParserService {
  rpc Parse(stream ParseChunk) returns (stream ParseResult);
}

message ParseChunk {
  string doc_id = 1;
  bytes  content = 2;
  int32  chunk_index = 3;
}

message ParseResult {
  string doc_id = 1;
  int32  chunk_index = 2;
  repeated Paragraph paragraphs = 3;
  repeated Table tables = 4;
  repeated float embedding = 5;
}
```

Go側では `google.golang.org/grpc` を使って長い接続を確立し、Python側では `grpcio` を使って Servicer を実装します。双方向の通信により、ワーカーは解析を行いながらデータを送り返すことができ、全データが収集されるまで待つ必要がありません。

## 境界をまたぐ呼び出しには HTTP/JSON

alchemy-furnaceのGoゲートウェアは、Pythonの合成エンジンを利用しています。私が使用しているのはHTTPです。その理由は三つあります：一つ目は、合成処理に時間がかかることです（複数のLLMサプライヤーを調整する必要があります）。gRPCのストリーム特性を十分に活かすことができません。二つ目は、開発期間中にcurl/Postmanを使ってHTTPを直接デバッグするのが、はるかに便利だからです。三つ目は、ゲートウェアの前にNginxがあるため、HTTPパスのタイムアウト、リトリーブ、ログ処理がより成熟しています。

```go
// alchemy-furnace 网关调用 Python 合成引擎
type FusionRequest struct {
    SkillIDs  []string `json:"skill_ids"`
    Strategy  string   `json:"strategy"`
    Model     string   `json:"model"`
}

func (c *FusionClient) Fuse(ctx context.Context, req *FusionRequest) (*FusionResult, error) {
    body, _ := json.Marshal(req)
    httpReq, _ := http.NewRequestWithContext(ctx, "POST", c.baseURL+"/fuse", bytes.NewReader(body))
    httpReq.Header.Set("Content-Type", "application/json")
    resp, err := c.hc.Do(httpReq)
    if err != nil {
        return nil, err
    }
    defer resp.Body.Close()
    var out FusionResult
    if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
        return nil, err
    }
    return &out, nil
}
```

## 四つの判断材料

第一点として、gRPCのPython側の性能はそれほど優れていません。少し逆に感じるかもしれませんが、PythonはGILの制約を受けており、同期型のサーバーの処理能力は一般的に低いです。そのため、`grpc.aio`を使った非同期処理や複数のプロセスを利用して性能を向上させる必要があります。GoからPythonを呼び出す際、ボトルネットは通常、Python側のCPUにあり、プロトコルの処理量はそれほど多くありません。データセット管理サービスでは、Go側で並列処理の度合いを制御し、複数のPythonプロセスを利用して横向きの拡張が可能です。

第二に、gRPCのデバッグコストは実際に存在します。リダイレクトトレーター、エラーコード、ペイロードの確認などは、HTTPよりも複雑です。また、KubeSphereでのパケットの取得も直感的ではありません。私の方法としては、内部のgRPCサービスではリフレクション機能をデフォルトで有効にし、開発期間中はgrpcurlを使用してデバッグを行います。本番環境では必ずJaegerを接続し、各呼び出しのメソッド、状態、時間消費をトレースに記録します。

第三点、バージョンの互換性を保つためには、規則を守る必要があります。Protobufのフィールドは変更できず、タイプも変更できません。また、タグの再利用も禁止されています。これはJSONよりも厳格です。私はCIで`buf breaking`のチェックを追加しました。これにより、誰かが省庁省事でフィールドを変更してしまい、古いクライアントで解析が混乱することを防ぎます。

第四点、流式シーンにおけるgRPCの利点は明らかです。データセット管理サービスでは、大きなドキュメントを解析するのに数十秒かかります。HTTPのループリクエストや長期接続を使ってJSONを取得する場合、接続管理やタイムアウトの処理が面倒です。gRPCの双方向ストリームは、「一度リクエストし、結果を分割して送る」という仕組みに自然に適しています。

## 今の私のプロトコル選び {#后来}

私の選択基準は以下の通りです：内部で高い並行性が必要な場合はgRPCを使用し、構造化されたデータ処理やストリーム処理にはHTTPを使用します。境界を越えるような、頻度が低く、利便性を重視する場合はHTTPを使用します。決して「先進的に見える」ためにどこでもgRPCを使用する必要はありません。また、手間を省くために頻度の高い内部ルートでJSONを使用することも避けるべきです。プロトコルは手段に過ぎず、ボトルネックやチームのメンテナンスコストを正しく計算すれば、答えは自然と出てきます。

> カバー写真：[thebarrowboy / Flickr](https://www.flickr.com/photos/48778414@N04/6848661735) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
