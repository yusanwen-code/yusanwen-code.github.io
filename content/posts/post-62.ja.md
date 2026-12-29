---
title: "OpenAI 互換 API で DeepSeek、Qwen、智譜、Kimi に接続する"
slug: "post-62"
date: 2026-04-16T10:30:00+08:00
draft: false
image: /images/post-62-cover.jpg
tags: ["LLM", "マルチプロバイダー", "OpenAI互換性"]
categories: ["AI"]
description: "DeepSeek、Qwen、智譜、Kimi などを共通の OpenAI 互換アダプターで扱う。"
---

## 企業顧客は一社のモデルだけでは困る

ナレッジベースのQAサービスを提供する際、私たちは次の現実に直面しています：企業の顧客は、必ずしも一つの大規模モデルだけを使用することはできません。一部の顧客は、国産モデル（通義、智譜、DeepSeek、Kimi、百川、文心）の使用がデータのコンプライアンス要件である場合があります。また、プライベートなVLLMやHuggingFaceの推理サービスを利用する顧客もいます。さらに、コストや品質に応じて、異なるモデルを選択する顧客もいます。もしビジネスコード内で各社のSDKを直接使用するならば、認証方法やリクエストフィールド、ストリーム形式の違いだけでも問題があります。モデルを変更する際には、さらなる手間がかかるでしょう。

アルケミー・ファーネスはオープンソースプロジェクトとして、ユーザーを特定の企業に固定させることはできません。そのため、私の方法は以下の通りです：すべてのサプライヤーはOpenAIの互換性プロトコルに従い、統一されたアダプター層によって差異をカバーし、ビジネス層ではproviderとmodelのみを認識します。この記事では、この層の設計方法について説明しています。

## 各社に共通する OpenAI 互換 API

手を動かす前に、現状を観察しました。主流の国産モデルは、ほとんどがOpenAIに互換性のある `/v1/chat/completions` というエンドポイントを提供しています。DeepSeek、通義（DashScopeの互換性モード）、智譜、Kimi（Moonshot）、百川、文心、そして自動運営のVLLMやOllamaも同様です。これは、ほとんどのサプライヤーが同じリクエスト構造を共有できることを意味します。違いは、base_url、api_key、一部のデフォルトパラメータ、そしてストリームチャンクに関する小さな違いに過ぎません。

アダプター層の抽象化は非常に薄いです。ただ3つの要素があります：

- `ProviderConfig`：各サプライヤーの基準URL、api_key（暗号化された状態で保存されます。詳細は次の記事を参照してください）、デフォルトのモデル、関数呼び出しのサポートの有無、ストリーム処理のサポートの有無；
- `LLMClient`：統一されたインターフェースです。メソッドは `Complete(ctx, Request) (Response, error)` と `Stream(ctx, Request) (<-chan Chunk, error)` です。
- `Router` はリクエストの provider フィールドからクライアントを選ぶ。指定がなければ既定のルールを使い、低コストなら DeepSeek、高い推論能力が必要なら上位モデルに振り分ける。

業務コード（錬丹エンジンを含む）は、サプライヤーを全く認識しません：

```python
resp = await llm_client.complete(
    provider="deepseek",
    model="deepseek-chat",
    system=meta_prompt,
    user=user_prompt,
    temperature=0.7,
)
```

## アダプターの実装

Pythonエンジン内のアダプター層は、httpxを基にしており、OpenAIと互換性のあるプロトコルを使用しています：

```python
import httpx
from typing import Protocol

class LLMClient(Protocol):
    async def complete(self, *, provider: str, model: str,
                       system: str, user: str,
                       temperature: float = 0.7,
                       tools: list[dict] | None = None) -> str: ...

PROVIDER_BASE_URLS = {
    "deepseek": "https://api.deepseek.com/v1",
    "qwen":     "https://dashscope.aliyuncs.com/compatible-mode/v1",
    "zhipu":    "https://open.bigmodel.cn/api/paas/v4",
    "kimi":     "https://api.moonshot.cn/v1",
    "baichuan": "https://api.baichuan-ai.com/v1",
    "wenxin":   "https://aip.baidubce.com/rpc/2.0/ai_custom/v1/wenxinworkshop",
    "vllm":     None,  # 自托管，从配置读
    "ollama":   "http://localhost:11434/v1",
}

class UnifiedLLMClient:
    def __init__(self, key_provider, timeout: float = 60.0):
        self._key_provider = key_provider  # 解密返回 api_key
        self._http = httpx.AsyncClient(timeout=timeout)

    async def complete(self, *, provider, model=None,
                       system, user, temperature=0.7, tools=None):
        cfg = self._config_for(provider)
        payload = {
            "model": model or cfg.default_model,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user},
            ],
            "temperature": temperature,
        }
        if tools and cfg.supports_tools:
            payload["tools"] = tools

        resp = await self._http.post(
            f"{cfg.base_url}/chat/completions",
            headers={"Authorization": f"Bearer {cfg.api_key}"},
            json=payload,
        )
        resp.raise_for_status()
        data = resp.json()
        return data["choices"][0]["message"]["content"]

    async def stream(self, *, provider, model=None,
                     system, user, temperature=0.7):
        cfg = self._config_for(provider)
        payload = {
            "model": model or cfg.default_model,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user},
            ],
            "temperature": temperature,
            "stream": True,
        }
        async with self._http.stream(
            "POST", f"{cfg.base_url}/chat/completions",
            headers={"Authorization": f"Bearer {cfg.api_key}"},
            json=payload,
        ) as resp:
            resp.raise_for_status()
            async for line in resp.aiter_lines():
                if not line.startswith("data: "):
                    continue
                chunk = line[6:]
                if chunk.strip() == "[DONE]":
                    break
                yield parse_sse_chunk(chunk)
```

Goのゲートウェイ側では、LLMを直接呼び出すことはありません（合成ロジックはPythonで実装されています）。しかし、サプライヤーの設定やKeyの管理時に接続性を確認する必要があります。これは標準ライブラリを使用して検証できます。

```go
func (s *ProviderService) TestConnect(ctx context.Context, provider string) error {
    cfg, err := s.loadConfig(ctx, provider)
    if err != nil {
        return err
    }
    req, _ := http.NewRequestWithContext(ctx, "POST",
        cfg.BaseURL+"/chat/completions",
        strings.NewReader(`{"model":"`+cfg.DefaultModel+
            `","messages":[{"role":"user","content":"ping"}],"max_tokens":4}`))
    req.Header.Set("Authorization", "Bearer "+cfg.APIKey)
    req.Header.Set("Content-Type", "application/json")
    resp, err := s.httpCli.Do(req)
    if err != nil {
        return fmt.Errorf("connect: %w", err)
    }
    defer resp.Body.Close()
    if resp.StatusCode != 200 {
        body, _ := io.ReadAll(resp.Body)
        return fmt.Errorf("provider %s returned %d: %s",
            provider, resp.StatusCode, body)
    }
    return nil
}
```

## 提供元ごとに異なる互換性の落とし穴

DeepSeekとKimiの互換性は最も高く、ほぼアダプターの必要がありません。通義のDashScope互換モードでは、一部のフィールド（例えば`result_format`）の動作が公式のOpenAIとは異なります。智譜の初期バージョンでは、tool_callsフィールドの命名が異なっていました。文心のOpenAI互換モードは比較的遅く導入され、過去にはaccess_tokenの処理が別途必要でした。

提供元ごとの違いは大きな条件分岐にせず、`ProviderConfig` の `supports_tools`、`stream_chunk_path`、`auth_style` で表す。解析時にフラグを参照すれば主な処理の流れを統一できる。通常、新規プロバイダーは設定の追加だけで対応できる。

穴が最も集中しているのは、流式SSEの部分です。一部のサプライヤーは、チャンク内に使用量を含んでいますが、そうでない場合もあります。また、最後のチャンクの前に空行を挿入する場合もあります。Ollamaの/v1モードと、ネイティブの/api/chatフィールドは異なります。私は`parse_sse_chunk`内で統一化を行い、外部には`{content, tool_calls, done}`のみを出力しています。各サプライヤーの面倒な処理は、適応層に任せています。ナレッジベースのQ&Aサービスを提供する際に、この層で損失を被ったため、今回は最初から流式の統一化をしっかりと行いました。

タイムアウトや再試行は、各プロバイダーごとに個別に設定する必要があります。DeepSeekの長文生成には30秒を超える場合があり、VLLMの自動運営ネットワークではジッターが発生することが一般的です。Ollamaでは、モデルを初めて読み込む際には10秒以上かかります。私は各プロバイダーに対して個別のタイムアウトと再試行を設定しています。再試行は5xxや接続エラーの場合にのみ有効です。4xxの場合は盲目的に再試行を行わず、特に400のパラメータエラーや429の制限リクエストの場合は、無駄に再試行してしまうと割り当て量がオーバーしてしまいます。

モデルルートは決めつけないでください。ルーターは、タスクの種類に応じて供給業者を選択することをサポートしています。錬丹のアイデンティティ句生成には、低温で安定したモデルを使用し、統合使用には少し高い温度のモデルを使用します。通常の対話では、ユーザーの設定に従って処理されます。設定内容はデータベースに保存され、運営側で調整可能であり、公開する必要はありません。

また、APIキーの漏洩リスクも存在します。フロントエンドのデバッグ時に、供給元のbase_urlやAPIキーを直接公開すると、それはまさにAPIキーの漏洩に等しいです。そのため、すべてのLLMの呼び出しはPythonエンジンを通じて行われ、ブラウザはGoゲートウェアとのみ通信します。キーは常にフロントエンドには渡されず、暗号化されて保存されます。これについては次の記事で詳しく説明します。

## 振り返って

OpenAIの互換性プロトコルにより、複数のサプライヤーが参加できるようになり、「各社独自のSDK」という状況から、「一つのHTTP接続と少量の機能設定」という状況へと変わりました。このような適応性は、ビジネスコードの安定性を保つ上で大きな利点です。新しいサプライヤーを追加する際には、主に設定作業のみで済み、アルゴリズムのロジックや対話ロジックには全く手を入れません。クラウド上の国産モデルも利用可能であり、自管理型のVLLMやOllamaも利用可能です。選択権はユーザーとデプロイヤーに与えられています。

> カバー写真：[Asurnipal / Wikimedia Commons](https://commons.wikimedia.org/w/index.php?curid=108237140) · [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)
