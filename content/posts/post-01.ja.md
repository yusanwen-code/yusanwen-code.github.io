---
title: "fasthttp から go-zero へ。クライアント・サーバー型からブラウザー型への移行記"
slug: "post-01"
date: 2023-09-06T10:30:00+08:00
draft: false
image: /images/post-01-cover.jpg
tags: ["go-zero", "fasthttp", "アーキテクチャ移行"]
categories: ["アーキテクチャ"]
description: "動物病院向け SaaS を fasthttp の常時接続から go-zero のマイクロサービスへ移行した記録。"
---

## 旧アーキテクチャの限界

以前、動物病院向け SaaS を作る会社で働いていた。当時のシステムは典型的な C/S 構成で、Windows クライアントが fasthttp でサーバーと接続を維持し、独自のバイナリプロトコルでメッセージを配信していた。初期は安定していたが、導入先が数千施設に増えるにつれて問題が出てきた。クライアントの更新は難しく、プロトコルを変えれば両側で互換性を保つ必要がある。接続が特定のノードに紐付くため、サーバーの水平拡張も難しい。何より、すべての業務ロジックを一つのアプリに詰め込んでいて、受付手順を少し変えただけでシステム全体の回帰テストが必要だった。

2023年に B/S 構成への移行を決めた。ブラウザーから直接利用できるようにし、バックエンドには go-zero を選んだ。

クライアントとサーバーの常時接続を、ブラウザーからゲートウェイへの HTTP リクエストに置き換えた。ゲートウェイは gRPC で個々の業務サービスを呼び出す。

## サービスの分割方法

go-zero に惹かれた理由は、サーキットブレーカー、レート制限、フォールバック、タイムアウト制御が標準で使えることだ。業務処理にミドルウェアを一つずつ組み込む手間が省ける。全体を API ゲートウェイ層と RPC サービス層に分けた。

- API 層では go-zero の `.api` ファイルで RESTful API を定義し、`goctl` でルーティング、ハンドラー、型のひな型を生成した。
- RPC 層では `goctl rpc new` で gRPC サービスを生成し、受付、診療、会計、在庫の四つに分けた。
- サービス登録には etcd を使った。ゲートウェイは `zrpc` で RPC クライアントに直接接続し、クライアント側で負荷を分散する。

以下は `.api` ファイルの一部だ。

```go
syntax = "v1"

type (
    RegisterRequest {
        PetId    int64  `json:"pet_id"`
        DoctorId int64  `json:"doctor_id"`
        DeptCode string `json:"dept_code"`
    }
    RegisterResponse {
        OrderNo string `json:"order_no"`
        Status  int    `json:"status"`
    }
)

service clinic-api {
    @handler RegisterHandler
    post /api/v1/register (RegisterRequest) returns (RegisterResponse)
}
```

生成されたハンドラーの役割は引数の検証と logic の呼び出しだけだ。業務処理を logic 層に集め、そこから `zrpc` で後続サービスを呼び出す。

```go
func (l *RegisterLogic) Register(req *types.RegisterRequest) (*types.RegisterResponse, error) {
    resp, err := l.svcCtx.ClinicRpc.Register(l.ctx, &clinic.RegisterReq{
        PetId:    req.PetId,
        DoctorId: req.DoctorId,
        DeptCode: req.DeptCode,
    })
    if err != nil {
        return nil, err
    }
    return &types.RegisterResponse{OrderNo: resp.OrderNo, Status: int(resp.Status)}, nil
}
```

`zrpc` クライアントは `servicecontext.go` で初期化する。etcd によるサービスディスカバリーとミドルウェアが用意されている。

```go
type ServiceContext struct {
    Config    config.Config
    ClinicRpc clinic.ClinicClient
}

func NewServiceContext(c config.Config) *ServiceContext {
    return &ServiceContext{
        Config:    c,
        ClinicRpc: clinic.NewClinicClient(zrpc.MustNewClient(c.ClinicRpc).Conn()),
    }
}
```

## 移行時の三つの落とし穴

一つ目は常時接続の終了方法だ。旧クライアントを使う施設が残っていたので、一斉に切り替えるわけにはいかなかった。ゲートウェイに変換層を設け、fasthttp で旧プロトコルを受けて gRPC で新サービスを呼んだ。段階的な切り替えに二か月かかった。一番困ったのは旧プロトコルに trace フィールドがなかったことだ。プロトコルをまたいで追跡できるよう、変換層で必ず traceId を付けた。

二つ目は goctl のテンプレートだ。標準の生成コードとチームの DAO 規約が合わず、テンプレートをフォークして GORM と Zap のログを組み込んだ。その後のサービスはこのテンプレートで生成でき、繰り返し作業がかなり減った。

三つ目は、最も気づきにくかったタイムアウト設定だ。go-zero では API 層、RPC クライアント、RPC サーバーの各層に設定が必要で、外側ほど長くする。さもないと上流がタイムアウトを返しても下流で処理が続く。私たちは API を5秒、RPC を3秒、DB クエリを1秒に設定し、大半の業務に対応できた。

## 移行を終えて

fasthttp の C/S 構成から go-zero の B/S 構成に移行した最大の収穫は、リリースのペースを変えられたことだ。ブラウザーからすぐ利用でき、クライアントの更新を待つ必要もない。サービスごとに独立してデプロイできる。ミドルウェア専任チームがいなくても go-zero のツールと運用機能でマイクロサービスを動かせたのは、中小規模のチームにとって大きかった。

> カバー写真：[cbowns / Flickr](https://www.flickr.com/photos/15417585@N00/2414578731) · [CC BY-SA 2.0](https://creativecommons.org/licenses/by-sa/2.0/)
