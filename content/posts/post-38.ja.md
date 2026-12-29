---
title: "企業内ツールの呼び出しに Function Calling を導入する"
slug: "post-38"
date: 2025-04-06T10:30:00+08:00
draft: false
image: /images/post-38-cover.jpg
tags: ["Function Calling", "ツール呼び出し", "LLM"]
categories: ["AI"]
description: "Function Calling のデモから、本番で使えるツール呼び出しの仕組みを作る。"
---

## プロンプトで指定した JSON は当てにならない

ナレッジベースのQ&Aサービスにおける最初のツール呼び出し方法は、ツールリストをシステムプロンプトに組み込み、モデルが自動的にJSONを出力することでした。しかし、結果としては、フィールドが漏れていることがよくあり、列挙値の入力が間違っていることがあり、さらには自然言語のテキストが返されることもありました。

その後、OpenAIの互換性プロトコルがFunction Callingをサポートするようになり、私たちはネイティブのtool_callsに切り替えたことで、状況は少し改善しました。しかし、実際の運用環境では新たな問題が発生しました：モデルが間違ったツールを選択したり、パラメータが不適切であったり、ツールの実行がタイムアウトしたり、複数回の呼び出しで死に回転に陥ったりしました。

この記事では、どうやって「実行可能」から「実際に使える状態」に変えるかについて説明しています。

## Tool インターフェースとレジストリ

私たちは `Tool` インターフェースを抽象化しました。すべてのツールはこのインターフェースを実装しています。フレームワークは、登録、スキーマの生成、パラメータのチェック、実行、そして結果のバックエントリを担当しています。

```go
type Tool interface {
    Name() string
    Description() string
    Schema() *jsonschema.Schema // 入参 JSON Schema
    Invoke(ctx context.Context, args json.RawMessage) (any, error)
}

type Registry struct {
    tools map[string]Tool
}

func (r *Registry) Definitions() []openai.Tool {
    defs := make([]openai.Tool, 0, len(r.tools))
    for _, t := range r.tools {
        defs = append(defs, openai.Tool{
            Type: "function",
            Function: openai.FunctionDefinition{
                Name:        t.Name(),
                Description: t.Description(),
                Parameters:   t.Schema(),
            },
        })
    }
    return defs
}
```

各ツールは、入力パラメータの構造体を宣言し、タグを使用してJSONスキーマを生成します。これにより、手書きのスキーマとコードの乖離を避けることができます。

```go
type SearchDatasetArgs struct {
    DatasetID string `json:"dataset_id" jsonschema:"required,description=数据集ID"`
    Query     string `json:"query" jsonschema:"required,description=检索关键词"`
    TopK      int    `json:"top_k" jsonschema:"description=返回条数,default=5"`
}

func (s *SearchDatasetTool) Schema() *jsonschema.Schema {
    return jsonschema.Reflect(&SearchDatasetArgs{})
}
```

## 実行ループが肝心

ユーザーのリクエストごとに `maxIterations` を1つ保持します（デフォルトは5）。モデルの応答を取得するたびに：

1. もし`tool_calls`がない場合は、内容を最終回答として返信します。
2. もしあれば、各ツールを順番に実行し、結果を`role=tool`というメッセージ付きで会話の履歴に追加します。
3. 再度リクエストを行います。これは、モデルがもはやツールを呼び出さないか、または反復回数の上限に達するまで続けられます。

```go
for iter := 0; iter < maxIter; iter++ {
    resp, err := s.llm.Chat(ctx, msgs, tools)
    if err != nil {
        return nil, err
    }
    if len(resp.ToolCalls) == 0 {
        return resp.Content, nil
    }
    for _, call := range resp.ToolCalls {
        tool, ok := reg.Get(call.Function.Name)
        if !ok {
            msgs = append(msgs, toolErrMsg(call.ID, "tool not found"))
            continue
        }
        if err := validateArgs(tool.Schema(), call.Function.Arguments); err != nil {
            msgs = append(msgs, toolErrMsg(call.ID, err.Error()))
            continue
        }
        result, err := invokeWithTimeout(ctx, tool, call.Function.Arguments)
        if err != nil {
            msgs = append(msgs, toolErrMsg(call.ID, err.Error()))
            continue
        }
        msgs = append(msgs, openai.ToolMessage(call.ID, result))
    }
}
```

## 五つの落とし穴

パラメータのチェックは必ず行う必要があります。たとえスキーマがあったとしても、モデルは型が間違っているか、列挙可能な値以外の値を出力する可能性があります。実行前にJSONスキーマでチェックを行い、エラーが発生した場合はユーザーに直接エラーメッセージを表示するのではなく、そのエラーチェック結果をモデルに渡して、モデルが自己修正できるようにします。通常、1〜2回のチェックで問題は解決できます。

ツールの数とその説明の質は厳しく管理されるべきです。ツールが多すぎると、モデル選びを間違える確率が急激に上昇します。私たちの経験では、一度の対話で使用するツールの数は15個を超えないようにしています。ツールの名前は動詞と目的語の構造（`search_dataset`、`export_order`）を使用し、説明には「いつ使用し、いつ使用しないか」を明確に記載します。これは、パラメータの説明を列挙するよりも、誤操作を減らすのに役立ちます。

実行は隔離される必要があり、タイムアウト時には対応策が必要です。ツールはデータベースをチェックしたり、第三者のAPIを呼び出す可能性があります。遅いツールが全体のセッションを台無しにすることがないようにする必要があります。各ツールの実行にはタイムアウト可能なコンテキストが含まれており、バッファ付きのチャネルを使って結果を送信します。タイムアウト時にはエラーを返し、モデルが再試行するかどうを決定します。

死循環には注意が必要です。`maxIterations`以外にも、各呼び出し時の「ツール名+パラメータ」のハッシュ値を記録します。2回連続で同じ呼び出しがあった場合は、その呼び出しを直接中断し、同じパラメータを使って何度も同じエラーが発生するのを防ぎます。

結果はカットされる必要があります。一部のツール（SQLクエリ、文献検索など）では、返されるデータ量が非常に多いため、直接コンテキストに埋め込むとトークンがオーバーロードする可能性があります。私たちはツールレベルで一括してカットや構造化された要約を行い、モデルに関連する最初のN件目のデータや総ヒット数のみを提供します。完全な結果は、引用IDを通じてフロントエンドが必要に応じて取得できます。

## 呼び出しループのどこで検証するか {#后来}

Function Callingのエンジニアリングにおいて、難点はモデルの不確実性に対する防御策です。スキーマチェック、実行の隔離、イテレーションの上限、結果のカットオフなどがこれに該当します。ナレッジベースのQ&Aサービスでは、統一されたツールインターフェースと実行ループを使用して、これらのクロスオーバーロジックをフレームワーク内に集約します。新しいビジネスツールは、インターフェースを実装し、説明を明確にすれば、安全にモデルに呼び出すことができます。

> カバー写真：[M McBey / Flickr](https://www.flickr.com/photos/158652122@N02/49467795397) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
