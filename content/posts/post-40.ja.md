---
title: "Eino で大量の文書を並行解析するパイプラインを組む"
slug: "post-40"
date: 2025-05-07T10:30:00+08:00
draft: false
image: /images/post-40-cover.jpg
tags: ["eino", "並行処理", "文書解析"]
categories: ["AI"]
description: "データセット管理サービスで Eino を使い、文書解析とベクトル化をつなぐ。"
---

## 一括取り込みに逐次処理が追いつかない

データセット管理サービスは、一括でアップロードされる学術文書（PDF/Word/画像）を処理する必要があります。各文書の処理ステップは以下の通りです：ダウンロード → フォーマット検査 → 解析抽出 → クリーリング・ブロック処理 → ベクトル化 → ベクトルデータベースへの登録。以前は、一連の関数呼び出しによって実装されていましたが、50ページのPDFを一括でアップロードするには数十秒かかりました。数百件の文書を一括でインポートする場合、単一のインスタンスでは明らかに不十分でした。直接goroutineを起動することも、並行処理のコントロールが難しく、エラーの伝播や段階的な圧迫も問題でした。

私たちは、バイトがオープンソースとして提供するeinoフレームワークを導入しました。このフレームワークのチェーン/グラフのオーケア機能を利用して、このワークロードを並行処理可能で、可観測性のあるDAGに変換しました。

## 外側にプール、内側に DAG

einoの核心的なアブストラクトは`Compose`です。つまり、各処理ステージを再利用可能なコンポーネントとして実装し、それらをチェーン状に連結します。並行処理が可能なステージ（例えば、文書内の複数ページの並行解析や、複数のチャンクによる並行エンバイディングなど）は`Graph`を通じて処理されます。

```go
// 组件签名示例：接收原始文档，输出解析后的结构化块
type Parser interface {
    Invoke(ctx context.Context, in *RawDoc, opts ...compose.Option) (*ParsedDoc, error)
}

type Chunker interface {
    Invoke(ctx context.Context, in *ParsedDoc, opts ...compose.Option) ([]*Chunk, error)
}

type Embedder interface {
    Invoke(ctx context.Context, in []*Chunk, opts ...compose.Option) ([]*VectorChunk, error)
}
```

チェーンを構築するということは、各コンポーネントを一つ一つ追加していくことです：

```go
chain, err := compose.NewChain[*RawDoc, *VectorResult]().
    AppendLambda(compose.InvokableLambda(downloader.Fetch)).
    AppendLambda(compose.InvokableLambda(parser.Parse)).
    AppendLambda(compose.InvokableLambda(chunker.Split)).
    AppendLambda(compose.InvokableLambda(embedder.EmbedBatch)).
    AppendLambda(compose.InvokableLambda(writer.Upsert)).
    Build()
```

単一文書内の複数ページを解析する際、私たちはGraphを使用して扇入扇出の処理を行います。解析器が`[]*Page`を出力した後、各ページを複数のワーカーに分散させ、並行してOCRやレイアウト認識を行い、その後でデータを集約します。einoは`AddGraphNode`と分岐を使用して、この層のトポロジーを明示的に表現することができます。これは手書きのgoroutine+WaitGroupよりもはるかに明確です。

バッチ入力には、ポンドを使用して外側のグローテーションプールを構築し、ドキュメントレベルの並行処理を制御します（次の記事で詳しく説明します）。各ドキュメント内の処理はeino Chainに任せ、これにより「外側のプール + 内側のDAG」という二層構造の並行処理が実現されます。

```go
func (s *Service) IngestBatch(ctx context.Context, docs []*RawDoc) error {
    group := pond.NewGroup(ctx)
    for _, d := range docs {
        d := d
        group.Submit(func() error {
            res, err := s.chain.Invoke(ctx, d)
            if err != nil {
                zap.L().Error("ingest failed", zap.String("key", d.ObjectKey), zap.Error(err))
                return err
            }
            zap.L().Info("ingest done", zap.Int("vectors", res.Count))
            return nil
        })
    }
    return group.Wait()
}
```

## 実装時に決めたこと

コンテキストの伝播。Eino ではノード間の値を `compose.Option` で渡せるが、ログとトレースには処理全体でテナント ID とトレース ID が必要だ。これらを `context.Context` に入れて各コンポーネントから ctx 経由で取得する。Option や入力構造体に追加せずに済み、シグネチャも変えずに済む。

バッチサイズと背圧。Embedding APIにはバッチサイズに制限があり、一度に多くのデータを送ると、ペイロードを超過したり、タイムアウトしたりします。私たちはEmbedder内でチャンクをmicro-batch（各バッチ16個）に分割し、順番に呼び出すことで、上層側でもコンポーネントとして機能します。上流の解析が速すぎたり、下流のライブラリの書き込みが追いつかない場合、einoのChannel通信は自然に背圧を生じさせ、メモリを無限に増やすことはありません。

部分的な失敗の処理についてです。文書内のあるページでOCRが失敗した場合でも、文書全体が失敗になるべきではありません。私たちはページレベルのファンアウトノードを用いて、エラーを軽減します。失敗したページはメタデータに記録され、そのページはスキップされます。成功したページは引き続き集約されます。文書全体がエラーを返すのは、ダウンロードやベクトルデータベースへの入力といった重要なステージでの失敗の場合のみです。

コンポーネントはステートレスである必要があります。ParserやChunkerといったコンポーネントはステートレスで再利用可能なように設計されています。設定情報（モデル名、ブロックサイズ）は構築時に注入され、実行時には読み取り専用です。このようにして、同じChainインスタンスを複数のgoroutineが並行して呼び出すことができ、毎回のリクエストで再構築する必要がありません。

可観測性。einoはコールバック機能をサポートしています。私たちはグローバルコールバックを登録し、各ノードの開始/終了時にトレースを記録し、Jaegerを使って、文書処理の各段階の所要時間を一つのトレースとしてまとめます。ボトルネットの特定は非常に直感的です。通常、最も遅いのはOCRとエンバイディングです。

## 逐次処理からページ単位の並行処理へ {#后来}

einoのおかげで、文書処理を一連の関連する関数呼び出しから、明示的で並行処理可能なプラットフォームに変わりました。コンポーネント化された後、各段階は独立して交換やテストが可能になり、グラフの扇状の流れはページレベルで並行処理され、非常にスムーズに動作します。データセット管理サービスでは、einoを使ってオペレーションを整理し、pondを使ってバッチ処理の並行を制御しています。この二層の連携により、バッチインポートの処理効率は初期のシリアル処理よりも桁違いに向上し、コードの可読性も大幅に改善されました。

> カバー写真：[Book scanner digitization National library of the Czech republic，Skot / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Book_scanner_digitization_National_library_of_the_Czech_republic.jpg) · [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)（縮小・圧縮）
