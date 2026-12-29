---
title: "コスト、性能、遅延でモデルを選ぶルーティング設計"
slug: "post-39"
date: 2025-04-22T10:30:00+08:00
draft: false
image: /images/post-39-cover.jpg
tags: ["モデルルーティング", "LLM", "コスト最適化"]
categories: ["AI"]
description: "質問応答サービスの共通アダプター上でモデルの選択とフォールバックを行う。"
---

## 簡単な質問にも最も高価なモデルを呼んでいた

ナレッジベースのQ&Aサービスは、OpenAI、Azure OpenAI、VLLMの自作モデル、HuggingFace、そして多くの国産モデル（DeepSeek、通義、智譜、Kimi、百川、文心）と連携する必要があります。異なるシナリストに応じて、モデルの要求は異なります。例えば、雑談系の場合は安価で迅速なモデルが必要であり、複雑な推論には強力なモデルが必要です。また、エンバイディングや再ランク付けには特別なモデルが必要です。もし呼び出し側が自分でモデルを指定する場合、簡単な問題に対して最も高価なモデルを使用したり、ある供給業者がサービスを停止させてしまうことがあります。

私たちは、統一されたLLM適応層の上に、モデルルーティングの層を追加しました。能力、コスト、遅延、可用性に基づいて、自動的に選択されます。このルーティングの仕組みについて説明していますが、経験した問題点も一緒に記録しておきます。

## モデルごとにタグを付ける

核心は、`Router` インターフェースと、ポリシーに基づく一連の実装です。まず、登録表内の各モデルにタグを付けます。能力、単価、コンテキストの長さ、優先順位などは、設定ファイルに記載されます。

```yaml
models:
  - name: deepseek-chat
    provider: deepseek
    capabilities: [chat, tool_call]
    cost_per_1k: 0.001
    max_tokens: 8192
    priority: 3
  - name: gpt-4o
    provider: azure
    capabilities: [chat, tool_call, vision]
    cost_per_1k: 0.02
    max_tokens: 16384
    priority: 1
  - name: qwen-long
    provider: dashscope
    capabilities: [chat, long_context]
    cost_per_1k: 0.0005
    max_tokens: 1000000
    priority: 2
```

ルートエントリポイントは、`RouteRequest` というオブジェクトを受け取り、この呼び出しに必要な能力と予算の制約を記述しています：

```go
type RouteRequest struct {
    Capabilities []string // chat / tool_call / vision / long_context
    MaxCost      float64  // 单次最大成本（美元/千token），0 表示不限
    PreferFast   bool
    TenantID     string
}

type Router interface {
    Select(ctx context.Context, req RouteRequest) (*ModelEndpoint, error)
}
```

## 4段階の絞り込み

デフォルトでは、「能力によるフィルタリング → コストの制約 → 順位付け → フラッドチェック」という4つのステップで選定されます。

```go
func (r *DefaultRouter) Select(ctx context.Context, req RouteRequest) (*ModelEndpoint, error) {
    candidates := r.registry.Filter(func(m *ModelEndpoint) bool {
        return hasAllCaps(m.Capabilities, req.Capabilities)
    })
    if req.MaxCost > 0 {
        candidates = filterCost(candidates, req.MaxCost)
    }
    sort.SliceStable(candidates, func(i, j int) bool {
        if req.PreferFast {
            return candidates[i].P95Latency < candidates[j].P95Latency
        }
        return candidates[i].Priority < candidates[j].Priority
    })
    for _, m := range candidates {
        if r.breaker.Available(m.Name) {
            return m, nil
        }
    }
    return nil, ErrNoHealthyModel
}
```

アダプター層がエンドポイントを取得した後、統一された`Client`インターフェースを使用して呼び出しを行います。各プロバイダー間の違いは、プロバイダーの実装内で解消されます：

```go
type Client interface {
    Chat(ctx context.Context, req *ChatRequest) (*ChatResponse, error)
    Stream(ctx context.Context, req *ChatRequest) (<-chan *ChatChunk, error)
    Embed(ctx context.Context, req *EmbedRequest) (*EmbedResponse, error)
}
```

## 実際に出会った問題

能力タグの設定は、もう少し大雑把にするべきです。最初は「JSONモードのサポート」や「並行処理のツール呼び出し」もタグとして扱っていましたが、結果としてタグの数が増えすぎて、ルート選択が困難になりました。その後、chat、tool_call、vision、long_contextの4つの基本的な能力のみを残し、詳細な違いはprompt層と適応層に任せました。

ヒューズ・アースは必須です。あるサプライヤーが5xxエラーを発生させたり、タイムアウトしたりすると、すべてのトラフィックがそれに流れ込み、雪崩式の問題が発生します。私たちは各エンドポイントに対してスライディングウィンドウヒューズ・アースを設定しています。連続N回の失敗やエラー率が閾値を超えた場合、30秒間そのエンドポイントを無効にします。このようにして、段階的なフォールバックが自動的に行われます。

コストは単価だけで判断できない。安価なモデルは何度も再試行される可能性があり、また質問に答えない場合もあるため、総コストはむしろ高くなる。私たちは「平均トークン消費 × 単価」を実際のコスト指標としている。一部のテナントでは「品質優先」の設定が行われており、ルーティングは最も優先順位の高いモデルに直接割り当てられている。

長いコンテキストを専用のルートに分離する。通常のモデルではコンテキストの長さに制限があり、長い文書のQAは単純に切り捨てることができない。ルートが入力トークンが閾値に近いことを検出した場合、自動的にlong_context機能を持つモデル（例えばqwen-long）に切り替わり、これは呼び出し側にとって完全に透明な処理です。

ストリーム型と非ストリーム型の両方が同じルートを共有しています。SSEのストリーム出力は最初のトークンに依存する遅延に敏感です。PreferFastのシナリズムでは、単価はやや高いものの、P95が低いモデルを選ぶ方が好ましいです。ユーザー体験の違いは明らかです。

## ルーターに任せた判断 {#后来}

多モデルルーティングにより、「モデル選択」という工程がビジネスコードから分離されました。ビジネス側は「私がどのような能力が必要か、予算はいくらか」のみを記述することができ、ルーティングによってどのモデルを使用するかが決定され、異常が発生した場合には自動的にフォールバックされます。統一されたアダプター層とルーティングにより、新しいモデルをスムーズに導入し、サプライヤー間で切り替えることができ、全体の推論コストも予測可能な範囲内に抑えられます。

> カバー写真：[Elsie esq. / Flickr](https://www.flickr.com/photos/61132483@N00/347928333) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
