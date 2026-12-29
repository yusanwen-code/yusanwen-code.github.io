---
title: "動物病院向け SaaS のマイクロサービス間通信に gRPC を導入する"
slug: "post-02"
date: 2023-09-22T10:30:00+08:00
draft: false
image: /images/post-02-cover.jpg
tags: ["gRPC", "go-zero", "マイクロサービス"]
categories: ["マイクロサービス"]
description: "動物病院向け SaaS のサービス分割で、gRPC の proto、インターセプター、エラーコードをどう設計したか。"
---

## HTTP と JSON でしのいだ時期に積み重なった問題

ペット医療のSaaSシステムをgo-zeroのマイクロサービスに分割した後、予約、診察、料金計算、在庫管理の4つのサービス間での呼び出しが頻繁に行われています。最初は手間を省くために、サービス間で直接HTTP+JSONを使って通信していましたが、問題がすぐに発生しました：APIのフィールドに強制的な制約がなく、料金計算サービスでフィールド名が変更された際に、予約サービスが同期されず、直接パニックに陥りました。また、JSONのシリアライズが、病歴のようなネストされた構造では性能が悪かったです。さらに問題なのは、統一されたエラーコードがないことです。上流側から500エラーが届いた場合、それがビジネス上の異常なのか、システムの故障なのかを区別することができませんでした。

私たちは、内部通信をすべて gRPC に統合することを決定しました。

## proto の設計

デザイン上、私たちは一つの大原則を守っています：各サービスには独立したプロトコルパッケージを使用します。リクエストやレスポンスメッセージには`BaseResp`を統一された返信体として含めます。ビジネス上のエラーコードはgRPCのステータスを通じて送信されるのではなく、`BaseResp`内に配置されます。

なぜステータスを使わないのでしょうか？gRPCのステータスは、RPC層のエラーを表すのに適しています。例えば、タイムアウトやサービスが利用できないような場合です。しかし、ビジネス上のエラー（例えば、ペットの登録が完了した、医師の予約が満了したなど）をステータスで表す場合、インターリーターはこれら2種類のエラーを区別するのが難しいです。

```protobuf
syntax = "proto3";
package clinic;
option go_package = "./clinic";

message BaseResp {
  int32 code = 1;
  string msg = 2;
}

message CreateMedicalRecordReq {
  int64 pet_id = 1;
  int64 doctor_id = 2;
  string chief_complaint = 3;
  repeated string symptoms = 4;
}

message CreateMedicalRecordResp {
  BaseResp base = 1;
  int64 record_id = 2;
  string record_no = 3;
}

service ClinicService {
  rpc CreateMedicalRecord(CreateMedicalRecordReq) returns (CreateMedicalRecordResp);
}
```

go-zeroによって生成されたサーバーコード内で、`etc/*.yaml` ファイルに監視アドレスやetcdへの登録情報を設定しています。

```yaml
Name: clinic.rpc
ListenOn: 0.0.0.0:8081
Etcd:
  Hosts:
    - etcd:2379
  Key: clinic.rpc
Timeout: 3000
```

クライアントは`zrpc.MustNewClient`を通じて接続を取得し、ローディング処理や再試行機能も備えています。また、統一されたログ記録やエラー処理のために、クライアント側のインタラッサーも追加しています。

```go
func UnaryClientInterceptor(ctx context.Context, method string,
    req, reply interface{}, cc *grpc.ClientConn,
    invoker grpc.UnaryInvoker, opts ...grpc.CallOption) error {

    start := time.Now()
    err := invoker(ctx, method, req, reply, cc, opts...)
    cost := time.Since(start)

    var code int32
    if err != nil {
        code = int32(codes.Code(err))
    }
    logx.WithContext(ctx).Infof("rpc call %s, code=%d, cost=%v", method, code, cost)
    return err
}
```

クライアントに登録する：

```go
client := zrpc.MustNewClient(c.ClinicRpc,
    zrpc.WithUnaryClientInterceptor(UnaryClientInterceptor),
)
```

## 三つの落とし穴

最初の問題は、protoフィールドの互換性です。gRPCでは、新しいフィールドには新しいタグ番号を使用する必要があり、既に削除されたフィールドの番号を再利用することはできません。私たちの初期の段階では、コンパクトさを優先して、廃止されたフィールドの番号を再利用してしまい、その結果、古いクライアント側でのエンコードが混乱しました。その後、CIに`buf breaking`というチェックを追加し、互換性のない変更がマスターバージョンに取り込まれるのを防ぎました。

二つ目の問題は、メッセージのサイズです。病歴記録には画像ファイルが添付されます（AIによる判読結果）。最初は、バイト単位でgRPCメッセージに直接送信していましたが、4MBの上限を超えるとエラーが発生しました。この問題を解決する方法は簡単です：メッセージにはS3の事前署名されたURLのみを送信し、画像ファイルはオブジェクトストレージ経由直接送信します。gRPCメッセージのサイズは数十KBに抑えられます。

三つ目はエラー処理の責任範囲だ。業務エラーコードを `BaseResp` に入れると、呼び出し元は毎回 `base.code != 0` を確認する必要があり、見落としやすい。そこで logic 層に `ToBaseResp(err)` を用意し、業務エラーとコードの対応を一元化した。上流では err が nil かどうかだけを見ればよく、毎回 BaseResp を展開する手間がなくなった。

## 振り返って

gRPCは、マイクロサービスの内部通信において、強制型の制約と性能の向上が実際に効果的です。go-zeroのetcdサービス検出と組み合わせることで、接続管理はほとんど手間がかかりません。実際に苦労するのは、protoの設計規則です：フィールドの番号が割り当てられた後は再利用できず、ビジネス上のエラーやRPCエラーは階層的に処理され、大容量のデータはオブジェクトストレージに保存され、メッセージ体には格納されません。

> カバー写真：[David Davies / Flickr](https://www.flickr.com/photos/44124390461@N01/5339417741) · [CC BY-SA 2.0](https://creativecommons.org/licenses/by-sa/2.0/)
