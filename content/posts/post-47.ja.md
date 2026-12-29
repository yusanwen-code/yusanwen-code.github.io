---
title: "LLM API のレート制限、リトライ、フォールバック"
slug: "post-47"
date: 2025-08-25T10:30:00+08:00
categories: ["AI"]
tags: ["レート制限", "リトライ", "フォールバック"]
description: "複数社の LLM を使う質問応答サービスで、レート制限、リトライ、フォールバックを実装する。"
draft: false
image: /images/post-47-cover.jpg
---

## 一社の障害でサイト全体の質問応答が停止

ナレッジベースのQ&Aサービスは、OpenAI、Azure、VLLM、HuggingFaceに加えて、DeepSeek、通義、智譜、Kimi、百川、文心など、国内の多くのサプライヤーと連携しています。また、オールラマというプライベートなデプロイメントもあります。各社の割り当て量、QPS、TPM、エラーコード、再試行の意味合いなどが異なります。初期の段階では、多くの問題に直面しました：ある会社では突然429エラーが発生し、無配慮の再試行により問題が悪化しました。別の会社ではストリームインターフェースが切断され、全体的な対話が中断しました。最悪の場合は、あるサプライヤー全体が使用できなくなり、全体的なQ&Aサービスが停止しました。

その後、私が主導して、統一されたLLM適応層を構築しました。リクエスト制限、再試行、デスタイナス処理といった機能を横断的な能力として取り入れ、ビジネスコードは単一のChatインターフェースにのみ対応しています。

## 三つの対策を切り分ける

三つの事柄はすべて、アダプター層内に存在します：

- レート制限：クライアント側では、供給業者とモデル次元に基づいてトラップバーを設定します。供給業者が与える割り当て量に基づき、控えめに80%の割引で設定します。これにより、実際に429エラーが発生することを防ぎます。
- 再試：再試可能なエラー（429、500、502、503、接続エラー、EOF）にのみ、指数退避再試が行われます。400/401/403などのビジネス関連のエラーは即座にキャッシュされます。ストリームリクエストで既にトークンが吐き出された場合は再試行されません。そうでなければ、フロントエンドで再びその文字が表示されることになります。
- フォールバック処理：あるサプライヤーのエラー率が閾値を超えた場合や、フランクジャンが開いた場合、自動的にリクエストを代替モデルにルーティングします。重要でないシーン（例えば、タイトル生成や要約など）では、フォールバックされたテキストを直接返すこともできます。

## レート制限、リトライ、サーキットブレーカー

リミッターについては、`golang.org/x/time/rate` を使用しています。各サプライヤーやモデルごとに1つのリミッターを設定し、それをmapで管理しています。

```go
type ModelKey struct {
    Provider string
    Model    string
}

type RateLimitManager struct {
    mu       sync.RWMutex
    limiters map[ModelKey]*rate.Limiter
    configs  map[ModelKey]LimiterConfig
}

func (m *RateLimitManager) Wait(ctx context.Context, key ModelKey) error {
    m.mu.RLock()
    lim, ok := m.limiters[key]
    m.mu.RUnlock()
    if !ok { return fmt.Errorf("no rate config for %s/%s", key.Provider, key.Model) }
    // Wait 会按令牌桶速率阻塞，直到拿到一个 token
    return lim.Wait(ctx)
}
```

再試の封送は、共通の`Do`関数を使用して行われます。指数退避とジャマイラーを組み合わせています：

```go
func isRetryable(err error, resp *http.Response) bool {
    if err != nil {
        // 网络层错误、EOF、超时都重试
        return true
    }
    if resp == nil { return false }
    switch resp.StatusCode {
    case 429, 500, 502, 503, 504:
        return true
    }
    return false
}

func (c *Client) doWithRetry(ctx context.Context, req *http.Request, maxAttempt int) (*http.Response, error) {
    var resp *http.Response
    var err error
    for attempt := 0; attempt < maxAttempt; attempt++ {
        // 等令牌
        if werr := c.rateLimit.Wait(ctx, c.key); werr != nil {
            return nil, werr
        }
        resp, err = c.http.Do(req)
        if !isRetryable(err, resp) {
            return resp, err
        }
        // 流式请求一旦开始吐字节，就不能重试
        if resp != nil && resp.Header.Get("Content-Type") == "text/event-stream" {
            return resp, err
        }
        // 优先用 Retry-After，否则指数退避
        wait := backoff(attempt, resp)
        select {
        case <-ctx.Done():
            return nil, ctx.Err()
        case <-time.After(wait):
        }
    }
    return resp, err
}

func backoff(attempt int, resp *http.Response) time.Duration {
    if resp != nil {
        if ra := resp.Header.Get("Retry-After"); ra != "" {
            if sec, err := strconv.Atoi(ra); err == nil {
                return time.Duration(sec) * time.Second
            }
        }
    }
    base := time.Duration(1<<attempt) * time.Second
    jitter := time.Duration(rand.Int63n(int64(500 * time.Millisecond)))
    return base + jitter
}
```

ヒューズ・フィルターは`sony/gobreaker`を使用しています。あるサプライヤーが連続して故障し、回路が開いた場合は、直接予備のルートに切り替えられます。

```go
type FallbackRoute struct {
    Primary  ModelKey
    Fallback ModelKey
}

func (r *Router) Chat(ctx context.Context, req ChatRequest) (*Response, error) {
    route := r.pick(req)
    resp, err := r.callWithBreaker(ctx, route.Primary, req)
    if err == nil { return resp, nil }

    // 主路失败，尝试备用
    if route.Fallback != (ModelKey{}) {
        r.logger.Warn("primary failed, fallback",
            zap.String("primary", route.Primary.Model),
            zap.Error(err))
        return r.callWithBreaker(ctx, route.Fallback, req)
    }
    return nil, err
}

func (r *Router) callWithBreaker(ctx context.Context, key ModelKey, req ChatRequest) (*Response, error) {
    cb := r.breakers.Get(key)
    res, err := cb.Execute(func() (interface{}, error) {
        return r.clients.Get(key).Chat(ctx, req)
    })
    if err != nil { return nil, err }
    return res.(*Response), nil
}
```

## 五つの落とし穴

最初の問題は、429的重試のトラブルシューティングでした。あるサプライヤーがサービスを制限した際、私たちのすべての並行リクエストが一斉にキャンセルされ、再試行されました。その結果、次の瞬間のリソースが一気に枯渇しました。その後、ジタールを導入し、再試行のタイミングを分散させ、`Retry-After`ヘッダを尊重することで、問題は緩和されました。

二つ目の問題は、非重複試行の処理です。チャットインターフェースで `request_id` などのフィールドが要求体に含まれている場合、再試行は一般的に安全です。しかし、一部のサプライヤーではこれをサポートしていないため、再試行によって料金が発生する可能性があります。私たちの方法としては、各対話ごとに業務側の `idempotency_key` を生成し、可能であればそのキーを渡します。サプライヤーがそれをサポートしていない場合は、ネットワークエラー時のみ再試行を行い、HTTP応答が得られたら即座に処理を終了します。

第三の問題は、リアルタイムの半成功状態です。SSE リアルタイム処理が何度かトークンを吐き出した後に切断される可能性があります。フロントエンドでは、その時点でレンダリングが行われています。この場合、ユーザーは重影を見ることになります。対策として、最初のチャンクが到着する前に切断することができ、安全に再試行することができます。一度チャンクが出力されると、エラーは直接フロントエンドに送られ、「出力中断、ここをクリックして再試行」というメッセージが表示されます。

第四の問題点は、予備モデルを簡単に選ぶことはできないということです。メインモデルは強力な推論モデルであり、小さなモデルにフォールバックすると、求める答えが得られない可能性があります。私たちは「能力の段階」に基づいてルートを設定します：メインルートが使用できない場合は、同じ段階の別のモデルを選ぶべきであり、無条件で最も安いモデルにフォールバックするべきではありません。

第五の問題は、ヒューズスプリッターが過敏すぎることです。最初は閾値を厳しく設定しすぎて、たった1回の500の値で回路が開じてしまい、重大な損害を与えてしまいます。最終的には、連続5回の失敗、または60秒以内にエラー率が50％を超えた場合にのみ回路が開じるように設定しました。半開じ探知には1回のリクエストだけを許可することで、安定性が大幅に向上しました。

## 呼び出し元に見せる障害処理 {#后来}

このシステムがオンラインになった後、どの供給業者が問題を抱えても、ナレッジベースのQ&Aサービスは「問題のある状態でも機能する」ことができ、ビジネス側にはほとんど影響がありません。振り返ってみると、LLMを統合する際の安定性の問題のほとんどは、モデル自体にあるのではなく、ネットワークや割り当てに関連しています。

> カバー写真：[wbaiv / Flickr](https://www.flickr.com/photos/9998127@N06/4432362793) · [CC BY-SA 2.0](https://creativecommons.org/licenses/by-sa/2.0/)
