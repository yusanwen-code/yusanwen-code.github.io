---
title: "API キーの暗号化保存とデモ用インメモリモックの設計"
slug: "post-63"
date: 2026-05-02T10:30:00+08:00
draft: false
image: /images/post-63-cover.jpg
tags: ["暗号化", "Mock", "API Key"]
categories: ["セキュリティ"]
description: "API キーを AES-GCM で暗号化して保存し、DEMO_MODE ではメモリ上のモックに切り替える。"
---

## API キーを平文で保存しない

アルケミー炉では、DeepSeek、通義、智譜、Kimiといったサプライヤーを接続する必要があり、ユーザーはコンソールで自分のAPIキーを入力する必要があります。このようなキーがMySQLに公開されてしまうと、データベースを読み取れる人にとっては後門の鍵を渡すことになります。バックアップの漏洩、運用上の誤操作、SQL注入など、どのような問題が発生しても、それは実際の資金損失につながる可能性があります。統一決済プラットフォームでの決済時には、「敏感データは決して公開された状態でデータベースに保存してはいけない」ということを痛感しています。署名キーやマーチャンツの秘密鍵などは、必ず暗号化される必要があります。

もう一つの実際の問題は、オープンソースプロジェクトのデモンストレーション体験です。私はオンラインデモを表示したいと思っています。訪問者は何のキーも設定せずに、錬丹のプロセスを体験できます。しかし、デモンストレーションは私のAPIリソースを実際に消費してはいけません。また、訪問者がデモンストレーションを通じて任意のLLM呼び出しを行うことも許されません。そこで`DEMO_MODE`という機能が登場しました。この機能を有効にすると、すべてのLLM呼び出しはメモリ上のモック処理になり、実際のサーバーには影響を与えません。この記事では、これら2つの設計について説明しています。

## AES-256-GCM とマスターキーのバージョン管理

共通鍵暗号には AES-256-GCM を使う。認証タグが付くため、暗号文が改ざんされると復号時の検証に失敗する。マスターキーは DB に保存せず、環境変数 `FURNACE_MASTER_KEY` で渡し、Kubernetes では Secret で管理する。各プロバイダーの設定に保存する内容は次のとおりだ。

- `key_ciphertext`：AES-GCMで暗号化されたAPIキー（Base64形式）
- `key_nonce`：各回帰時にランダムに生成されるnonce
- `key_version`：主キーのバージョン、順番で切り替え可能
- 明文を保存しない、主キーも保存しない。

マスターキーを更新できるように `key_version -> master_key` の対応表を環境変数 `FURNACE_MASTER_KEY_V1`、`_V2` で管理する。暗号化には最新版を使い、復号時はレコードに記録した版の鍵を使う。更新時はバックグラウンドで旧データを新しい鍵で再暗号化するため、サービスを止めずに済む。

Go側の暗号化サービス：

```go
type CryptoService struct {
    keys map[int][]byte // version -> key
    latestVer int
}

func NewCryptoService(m map[int][]byte) *CryptoService {
    return &CryptoService{keys: m, latestVer: findLatest(m)}
}

func (c *CryptoService) Encrypt(plaintext string) (
    ciphertext string, nonce string, ver int, err error,
) {
    ver = c.latestVer
    key := c.keys[ver]
    block, err := aes.NewCipher(key)
    if err != nil {
        return "", "", 0, err
    }
    gcm, err := cipher.NewGCM(block)
    if err != nil {
        return "", "", 0, err
    }
    n := make([]byte, gcm.NonceSize())
    if _, err := rand.Read(n); err != nil {
        return "", "", 0, err
    }
    ct := gcm.Seal(nil, n, []byte(plaintext), nil)
    return base64.StdEncoding.EncodeToString(ct),
        base64.StdEncoding.EncodeToString(n), ver, nil
}

func (c *CryptoService) Decrypt(ctB64, nonceB64 string, ver int) (string, error) {
    key, ok := c.keys[ver]
    if !ok {
        return "", fmt.Errorf("unknown key version %d", ver)
    }
    ct, err := base64.StdEncoding.DecodeString(ctB64)
    if err != nil {
        return "", err
    }
    nonce, err := base64.StdEncoding.DecodeString(nonceB64)
    if err != nil {
        return "", err
    }
    block, err := aes.NewCipher(key)
    if err != nil {
        return "", err
    }
    gcm, err := cipher.NewGCM(block)
    if err != nil {
        return "", err
    }
    pt, err := gcm.Open(nil, nonce, ct, nil)
    if err != nil {
        return "", fmt.Errorf("decrypt: %w (tampered?)", err)
    }
    return string(pt), nil
}
```

プロバイダーの設定は保存時に暗号化され、読み取り時には復号化されます（ただし、メモリ内では短時間のみ存在します）：

```go
func (s *ProviderService) SaveKey(ctx context.Context,
    provider, apiKey string) error {
    ct, nonce, ver, err := s.crypto.Encrypt(apiKey)
    if err != nil {
        return err
    }
    return s.repo.UpdateKey(ctx, provider, ct, nonce, ver)
}

func (s *ProviderService) GetDecryptedKey(ctx context.Context,
    provider string) (string, error) {
    cfg, err := s.repo.GetKey(ctx, provider)
    if err != nil {
        return "", err
    }
    return s.crypto.Decrypt(cfg.Ciphertext, cfg.Nonce, cfg.KeyVersion)
}
```

## DEMO_MODE で LLMClient を丸ごと差し替える

ブール型の設定です。この設定をオンにすると、以下のようになります：

- `LLMClient` は `MockLLMClient` に置き換えられ、どのような HTTP リクエストも送信されず、入力に基づいて生成された偽の応答が直接返されます（合理的な遅延が伴い、ストリーム処理のような動作です）。
- 供給業者のキー検証インターフェースは、「デモモードであり、実際のキーは設定されていません」と直接返信します。
- データベースは SQLiteのメモリライブラリまたは独立したデモライブラリを使用しており、データは実際の運用データとは混在しないようになっています。
- デモモードで作成された金丹や分身は、`demo=true`というマークが付けられており、実際のデータとして誤認識されることを防ぎます。

Pythonエンジン側のMockクライアント：

```python
import asyncio, random, time

class MockLLMClient:
    async def complete(self, *, provider, model=None,
                       system, user, temperature=0.7, tools=None):
        await asyncio.sleep(random.uniform(0.3, 0.9))
        if "identity" in system.lower() or "身份" in system:
            return "你是一位融合了多学科视角的思考者，擅长跨领域类比。"
        if "fuse" in system.lower() or "融合" in system:
            return (
                "# 身份\n你是一位融合型助手。\n\n"
                "# 原则\n- 先结构化拆解再回答\n- 用类比解释复杂概念\n"
            )
        return f"[DEMO] 收到你的问题（{len(user)} 字），这是模拟回答。"

    async def stream(self, *, provider, model=None,
                     system, user, temperature=0.7):
        full = await self.complete(
            provider=provider, system=system,
            user=user, temperature=temperature)
        for ch in full:
            await asyncio.sleep(0.02)
            yield {"content": ch, "tool_calls": None, "done": False}
        yield {"content": "", "tool_calls": None, "done": True}
```

エンジンを起動する際には、環境変数を使用して client を選択します。

```python
if settings.DEMO_MODE:
    llm_client = MockLLMClient()
else:
    llm_client = UnifiedLLMClient(key_provider=key_provider)
```

## 設計上のトレードオフ

GCMのnonceは絶対に再利用してはいけません。同じキーでnonceを繰り返し使用すると、セキュリティが完全に破壊されます。各エンコードの際には、`crypto/rand`を使って新しいnonceを生成し、それを暗号化されたデータと一緒に保存するのが標準的な方法です。自動増番号をnonceとして使用するのはやめてください。

主キーを環境変数に保存するだけで十分に安全ですか？中小規模のオープンソースプロジェクトにとって、環境変数とK8sのSecretを組み合わせるのが合理的な基準です。より高いセキュリティレベルを求める場合は、KMS（クラウドメーカーのキー管理サービス）を利用するべきです。これにより、アプリケーションは元の主キーを決して手に入れることができず、KMSの暗号化/復号化インターフェースのみを利用することができます。私はコード内に`KeyProvider`インターフェースを予約しており、ローカルでは環境変数を使用して実装しています。本番環境ではKMSの実装に置き換えることができ、ビジネスコードは変更する必要がありません。

解密されたキーは一時的にメモリに保持されます。Goのstringはクリアできず、理論上はメモリに残る可能性があります。リクエストを送信した後、長期間保持することはありません。httpxのリクエストが終了すると、参照は解放されます。極めて安全なシーンでは`[]byte`を使用し、使用後にクリアすることができますが、Goの標準ライブラリのHTTPヘッダーもstringであり、その利点は限られています。これはトレードオフの問題です。

DEMO_MODEは、書き込みのみを許可し、読み取りを許可しないようにする必要があります。最初は、デモモードを設定ファイルで判断していましたが、結果として対話インターフェースがキーを取得できずにエラーが発生しました。正しい方法は、LLMClientの層全体をMockに置き換えることです。これにより、ビジネスロジックに影響を与えることなく、Mockを使用できます。同様に、DEMO_MODE下でのデータベースの移行や定期タスクも省略する必要があります。これにより、デモ環境が実際のリソースに接続することを防ぐことができます。

モックは十分に「似ている」必要があります。そうでなければ、フロントエンドのストリーム型入力の効果や、SSEのプログレスバー、ローディング状態を正しく測定することはできません。そのため、モックにはランダムな遅延が伴い、チャンクごとにデータを出力し、さらには異なるタスクに対して異なる構造の偽のプロンプトを返すことができます。これにより、フロントエンドは統合されたプログレスバー、ロードバースの表示、対話サブスクリプトを完全に実現できます。これはオープンソースプロジェクトのエクスペリエンスのハードルを下げるために非常に重要です。

もう一つの規則があります：テスト環境用のデモキーをリポジトリに渡さないことです。私は`.env.example`ファイル内に`DEMO_MODE=true`とプレースホルダーのみを残しておきます。CIでテストを行う際にはデモモードを使用し、実際のキーは必要ありません。

## 鍵の交換とデモ環境の起動 {#后来}

APIキーによる暗号化とDEMO_MODEの設定は、実際には同じことを行っているように見えます。どちらも「制御可能な範囲内で実行し、信頼性のない入力を防ぐ」という目的です。暗号化によってデータベースが漏洩することは、キーが漏洩することとは異なります。メインキーをバージョン管理することで、ローリング運用が可能になります。DEMO_MODEの設定により、誰もが安全に製品を体験でき、実際の限度額に影響されずに利用できます。適応層を通じてLLMClientを完全に置き換えることで、ビジネスに影響を与えることはありません。

安全設計では絶対的な安全性を追求するのではなく、リスクを階層化し、インターフェースを適切に管理することで、デフォルト設定で十分な安全性を確保できます。より高い要求には、KMSにスムーズにアップグレードすることができます。これは、統一決済プラットフォームから共通認証基盤のキー管理に至るまでの一連の経験から得た習慣です。

> カバー写真：[archer10 (Dennis) / Flickr](https://www.flickr.com/photos/22490717@N02/44662916642) · [CC BY-SA 2.0](https://creativecommons.org/licenses/by-sa/2.0/)
