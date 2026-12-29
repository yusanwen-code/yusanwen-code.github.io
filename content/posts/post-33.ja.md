---
title: "OpenAI、Azure、vLLM、Hugging Face の API を共通化する"
slug: "post-33"
date: 2025-01-18T10:30:00+08:00
draft: false
image: /images/post-33-cover.jpg
tags: ["LLM", "アダプター層", "OpenAI"]
categories: ["AI"]
description: "モデル提供元による仕様の違いを共通インターフェースで吸収する。"
---

## 多様なモデルの提供元

ナレッジベースのQ&Aサービスが接続するモデルの出所は多岐にわたります。OpenAIの公式API、Azure OpenAIを利用した企業向けのデプロイメント、社内でVLLMを使用して実行されるオープンソースモデル（Qwen、DeepSeek）、そしてHuggingFace TGIを通じてデプロイされるモデルもあります。4つの異なる出所、APIの形式、認証方法、ストリームプロトコルなど、それぞれに特徴があります。

業務コード内でif-else構造を使うことは可能ですが、そのたびに判断を追加すると、すぐに読みにくくなってしまいます。

問題はフォーマットだけではありません。ビジネス側は今日はGPT-4oを使用しているかもしれませんが、明日はコストの問題でDeepSeekに移行する可能性があります。繁忙期には、自動的にVLLM上のオープンソースモデルにフォールバックする必要があります。このような切り替えやフォールバックの作業は、毎回ビジネスコードと一緒に変更されるべきではありません。

ですから、私たちは統一されたアダプター層を作成しました。上層は一つのインターフェースのみに対応し、下層のモデルは設定可能で、交換可能で、ルーティング可能です。

## OpenAI 形式を基準にする

核心的なアプローチは、`LLMProvider`というインターフェースを定義することです。すべてのサプライヤーは同じメソッドを実装します。基準としてはどこを選ぶか？OpenAIです。そのAPIのフォーマットは既に実際の標準となっており、リクエストと応答の構造もそれに従って定義されています。他のサプライヤーは、アダプターを通じてこれを変換します。

このデザイン全体において重要なのは4つのポイントです：

1. 統一されたインターフェース：`ChatCompletion` と `ChatCompletionStream` という2つのメソッドで、入出力の構造はOpenAIのフォーマットに合致しています。
2. プロバイダー ファクトリー：モデルの名前と設定情報（baseURL、apiKey、apiType）に基づき、対応するプロバイダー インスタンスを作成します。
3. モデルルーティング：主備モデルのサポート、優先順位に基づくルーティング、コストに基づくルーティングをサポートしています。主モデルが故障した場合、自動的に備えモデルに切り替わります。
4. 能力声明：各プロバイダーは、自らがサポートする能力（関数呼び出し、ビジョン、JSONモード）を宣言しています。ルーティング時には、これに基づいて選択されます。

## 一つのインターフェースに二つのメソッド

インターフェースの定義は非常に短いです：

```go
type LLMProvider interface {
    Name() string
    ChatCompletion(ctx context.Context, model string, msgs []Message, opts ...CallOption) (*ChatResponse, error)
    ChatCompletionStream(ctx context.Context, model string, msgs []Message, opts ...CallOption) (<-chan ChatChunk, error)
    Supports(capability Capability) bool
}

type Capability string

const (
    CapFunctionCalling Capability = "function_calling"
    CapVision          Capability = "vision"
    CapJSONMode        Capability = "json_mode"
    CapStreaming       Capability = "streaming"
)
```

OpenAIと互換性のあるプロバイダーは、基礎クラスです。なぜなら、VLLM、DeepSeek、Tongyi、ZhipuなどはほとんどがOpenAIのフォーマットと互換性があるからです。必要なのは、baseURLとapiKeyの変更だけです。

```go
type OpenAICompatibleProvider struct {
    name       string
    baseURL    string
    apiKey     string
    httpClient *http.Client
    caps       map[Capability]bool
}

func (p *OpenAICompatibleProvider) ChatCompletion(ctx context.Context, model string, msgs []Message, opts ...CallOption) (*ChatResponse, error) {
    cfg := applyOptions(opts...)
    body := openAIChatRequest{
        Model:       model,
        Messages:    toOpenAIMessages(msgs),
        Temperature: cfg.Temperature,
        MaxTokens:   cfg.MaxTokens,
        Stream:      false,
    }
    if cfg.JSONMode {
        body.ResponseFormat = &openAIResponseFormat{Type: "json_object"}
    }

    data, _ := json.Marshal(body)
    req, err := http.NewRequestWithContext(ctx, "POST", p.baseURL+"/chat/completions", bytes.NewReader(data))
    if err != nil {
        return nil, err
    }
    req.Header.Set("Authorization", "Bearer "+p.apiKey)
    req.Header.Set("Content-Type", "application/json")

    resp, err := p.httpClient.Do(req)
    if err != nil {
        return nil, err
    }
    defer resp.Body.Close()

    if resp.StatusCode >= 400 {
        return nil, parseAPIError(resp)
    }

    var raw openAIChatResponse
    if err := json.NewDecoder(resp.Body).Decode(&raw); err != nil {
        return nil, err
    }
    return fromOpenAIResponse(&raw), nil
}
```

フローティングは別の方法です。SSEは行ごとに解析され、すべて`ChatChunk`チャンネルに変換されます：

```go
func (p *OpenAICompatibleProvider) ChatCompletionStream(ctx context.Context, model string, msgs []Message, opts ...CallOption) (<-chan ChatChunk, error) {
    // 请求构造同上，Stream 设为 true
    // 发起请求后逐行读取 SSE，解析 data: {...} 行
    out := make(chan ChatChunk, 32)
    go func() {
        defer close(out)
        scanner := bufio.NewScanner(resp.Body)
        for scanner.Scan() {
            line := scanner.Text()
            if !strings.HasPrefix(line, "data: ") {
                continue
            }
            payload := strings.TrimPrefix(line, "data: ")
            if payload == "[DONE]" {
                return
            }
            var chunk openAIChunk
            if err := json.Unmarshal([]byte(payload), &chunk); err != nil {
                continue
            }
            if len(chunk.Choices) > 0 {
                out <- ChatChunk{
                    Content: chunk.Choices[0].Delta.Content,
                    Role:    chunk.Choices[0].Delta.Role,
                }
            }
        }
    }()
    return out, nil
}
```

## ルーターがプロバイダーを選ぶ仕組み

プロバイダーが登録された後、残りの問題は、どのユーザーにリクエストを送るかです。ルーターは、モデル名とプロバイダー名のマッピングを保持しており、必要に応じて能力声明をチェックします。

```go
type Router struct {
    providers map[string]LLMProvider
    routes    map[string]string // modelAlias -> providerName
}

func (r *Router) Register(name string, p LLMProvider) {
    r.providers[name] = p
}

func (r *Router) Route(modelName string, requiredCaps ...Capability) (LLMProvider, error) {
    providerName, ok := r.routes[modelName]
    if !ok {
        return nil, fmt.Errorf("no route for model: %s", modelName)
    }
    p := r.providers[providerName]
    for _, cap := range requiredCaps {
        if !p.Supports(cap) {
            // 降级：找一个支持该能力的备用 Provider
            if fallback := r.findFallback(cap); fallback != nil {
                return fallback, nil
            }
            return nil, fmt.Errorf("provider %s missing capability %s", providerName, cap)
        }
    }
    return p, nil
}
```

`Route` で注目したいのはフォールバック処理だ。主プロバイダーに必要な機能がなければ、その機能を持つ予備のプロバイダーを探し、見つからない場合だけエラーを返す。ここで機能の宣言が役立つ。名前に加え、実際に対応できるかも確認して振り分ける。

## 各社の仕様の違い

実際に時間をかけているのは、インターフェースの記述ではなく、各社の違いをなくすことです。

Azure OpenAIは、他のOpenAIとは異なるURL形式や標準的なパスフレーズを使用しています。パスフレーズは`/openai/deployments/{deployment}/chat/completions?api-version=xxx`という形で、デプロイメント名を含むパスフレーズです。認証の際には`Authorization: Bearer`ではなく、`api-key`ヘッダーが使用されます。私たちはAzure用に独自のProviderを作成しました。これにより、リクエストとレスポンスの構造を再利用することができます。

VLLMはOpenAIのフォーマットと基本的に互換性がありますが、初期バージョンではtool_callsのチャンク構造に違いがあり、delta内のフィールドが時々空になっていました。適応層では、空のチャンクは直接スキップされることになっており、これは低コストでの互換性処理と言えます。

HuggingFace TGIのメッセージ形式の違いはさらに大きく、`messages`の代わりに`inputs`を使用しています。その後、TGIはMessages APIを導入し、状況はかなり改善されました。旧バージョンでは、変換するための専用のアダプターを作成していました。

エラー処理も統一されるべきです。同じように、制限リクエストがある場合、OpenAIからは429が返され、Azureからも429が返されますが、ヘッダーが異なります。VLLMでは、直接500が返される可能性があります。アダプター層では、429、500、502、503を再試行可能なエラーとして認識し、指数退避を用いて再試行が行われます。

最後に、熱更新の設定があります。モデルルートテーブルは設定センターに配置されており、新しいサプライヤーを追加したり、ルートを調整する際にはサービスを再起動する必要がありません。設定の変更を監視し、ルートテーブルを更新するだけで済みます。モデルの切り替えは、設定の変更に過ぎず、この層の適応性が最も直接的な利点です。

## 振り返って

この抽象的な価値とは、「変化の隔離」です。新しいモデル供給業者を追加し、`LLMProvider`インターフェースを実装し、登録するだけで、上層のビジネスコードは何も変更されません。OpenAIのフォーマットを基準にすることも実用的です。ほとんどの新しい供給業者は、この標準に積極的に準拠しています。この層があることで、モデルの切り替えやフォールバックは、単にルート設定を変更するのと同じくらい、難しいことではありません。

> カバー写真：[kewl / Flickr](https://www.flickr.com/photos/58411470@N00/7006904747) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
