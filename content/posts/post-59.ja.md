---
title: "エージェントの人格特性を再利用可能なスキルにまとめる"
slug: "post-59"
date: 2026-02-28T10:30:00+08:00
draft: false
image: /images/post-59-cover.jpg
tags: ["Agent", "Prompt", "スキルパッケージ"]
categories: ["AI"]
description: "長いプロンプトだけで人格を管理する難しさと、金丹のスキルパッケージの構造。"
---

## 十数本のプロンプトを管理しきれなくなった

ナレッジベースのQ&Aサービスにおいて、私たちは最初に企業の顧客に「Agent」をカスタマイズしました。つまり、システムのプロンプトを変更するのです。冒頭には「あなたはXXアシスタントです」と書き、中間には適切なトーンを加え、終わりにはいくつかの禁忌を記載します。しかし、この作業は非常に手間がかかります。顧客Aには「学術的で厳密な」ものが必要で、顧客Bには「明るく親しみやすい」ものが必要です。2つのプロンプトの内容はほぼ同じであり、1つの変更点を修正するには、十数件のプロンプトを同時に修正する必要があります。さらに悪いことに、プロンプトを長くすると、モデルが後半の指示を守る度合いが明らかに低下します。「必ずMarkdownの表形式で回答する」や「回答は3文以内にする」といった制約がしばしば無視されます。

アルキメリズムの炉を作る際、私は根本から考え方を変えることにしました。個人の性格を一つの散文として記述するのではなく、構造化されたフィールドに分けて、各フィールドに明確な役割を割り当てます。最終的には、プログラムがそれらを組み合わせて提示します。これが「エリクシール」スキルパックです。

## 人格をフィールドに分ける

金丹とは、バージョン化された構造化文書のことです。主要なフィールドには以下のものが含まれます：

- `identity`：アイデンティティの設定。一言で表すと、「あなたは経験豊富なGoバックエンドエンジニアです」ということです。
- `expertise`：専門分野のラベル配列。重みの検索と統合に使用されます（`["Go","分布式","RAG"]`）。
- `tone` は口調を複数の軸で数値化する。`formality: 0.8, conciseness: 0.6, humor: 0.2` のように記録すれば、「専門的かつ親しみやすく」という曖昧さが減る。
- `principles`：行動原則のリストです。各項目は、実行可能な命令です（「回答する前に、問題がどのレベルに属するかを判断する：プロトコル/フレームワーク/ビジネス」）。
- `constraints`：硬い制約（`max_length`、`forbidden_topics`、`must_use_markdown`）。
- `few_shots`：例示的な対話データ配列です。入力や出力は構造化されて保存され、本文内に埋め込まれることはありません。
- `tools`：呼び出すことができるツールの許可リスト（MCP/関数呼び出しに対応）。
- `priority` と `conflicts_with`：融合時の優先順位と衝突に関する記述。
- `version` と `content_hash`：バージョンとコンテンツのハッシュ値。これらはキャッシュや履歴管理に使用されます。

この構造の鍵は、それがLLMに表示されるものであると同時に、プログラムにも表示可能なものである点です（チェックや差分、統合が可能）。レンダリングのロジックはエンジンが一元的に制御され、ユーザーはフィールドのみを入力するだけで、プロンプト全体を直接書き込む必要はありません。

## 利用者が項目を埋め、エンジンが文章を生成する

Go側の構造体とGORMモデル（簡易版）：

```go
type Elixir struct {
    ID            int64     `gorm:"primaryKey;autoIncrement:false" json:"id"` // snowflake
    Name          string    `gorm:"size:128;not null" json:"name"`
    Version       int       `gorm:"not null;default:1" json:"version"`
    Identity      string    `gorm:"type:text" json:"identity"`
    Expertise     StringSlice `gorm:"type:json" json:"expertise"`
    Tone          ToneSpec  `gorm:"type:json" json:"tone"`
    Principles    StringSlice `gorm:"type:json" json:"principles"`
    Constraints   Constraints `gorm:"type:json" json:"constraints"`
    FewShots      []FewShot `gorm:"type:json" json:"few_shots"`
    Tools         StringSlice `gorm:"type:json" json:"tools"`
    Priority      int       `gorm:"default:100" json:"priority"`
    ConflictsWith StringSlice `gorm:"type:json" json:"conflicts_with"`
    ContentHash   string    `gorm:"size:64" json:"content_hash"`
    CreatedAt     time.Time `json:"created_at"`
}

type ToneSpec struct {
    Formality   float64 `json:"formality"`   // 0~1
    Conciseness float64 `json:"conciseness"`
    Humor       float64 `json:"humor"`
    Empathy     float64 `json:"empathy"`
}
```

「prompt」に変換する関数は、Pythonエンジンの側に配置されています。なぜなら、この部分はモデルのパフォーマンスに応じて頻繁に調整されるからです。

```python
def render_elixir(e: dict) -> str:
    parts = [f"# 身份\n{e['identity']}"]

    if e.get("expertise"):
        parts.append("# 专长\n" + "、".join(e["expertise"]))

    tone = e.get("tone", {})
    tone_line = []
    if tone.get("formality", 0) >= 0.7: tone_line.append("措辞正式严谨")
    if tone.get("conciseness", 0) >= 0.7: tone_line.append("回答简洁，避免铺垫")
    if tone.get("humor", 0) >= 0.5: tone_line.append("可适度幽默")
    if tone_line:
        parts.append("# 语气\n" + "；".join(tone_line))

    if e.get("principles"):
        parts.append("# 行为原则\n" +
            "\n".join(f"- {p}" for p in e["principles"]))

    c = e.get("constraints", {})
    if c:
        cons = []
        if c.get("max_length"): cons.append(f"回答不超过 {c['max_length']} 字")
        if c.get("must_use_markdown"): cons.append("使用 Markdown 排版")
        for t in c.get("forbidden_topics", []):
            cons.append(f"禁止讨论：{t}")
        if cons:
            parts.append("# 硬性约束\n" + "\n".join(f"- {x}" for x in cons))

    if e.get("few_shots"):
        shots = ["# 示例"]
        for i, fs in enumerate(e["few_shots"], 1):
            shots.append(f"## 示例 {i}\n用户：{fs['input']}\n助手：{fs['output']}")
        parts.append("\n".join(shots))

    return "\n\n".join(parts)
```

`content_hash`は、データを保存する際に計算され、`sha256`を用いて標準化されたJSONのアドレスを取得します。どんなフィールドの変更も、ハッシュ値に影響を与えます。これが、後でのキャッシュの無効化や、データの追跡に必要な基礎となります。

## 四つのトレードオフ

フィールドが多すぎると、ユーザーを遠ざけてしまいます。最初のバージョンでは、20以上のフィールドを設計しましたが、実際には自分で入力するのも面倒でした。その後、フィールドを必須項目（identity、expertise、principles）と選択可能項目（tone、few_shots、tools）に分けました。フロントエンドのエディターでは、折りたたみ式のパネルを使用しています。普通のユーザーは必須の項目だけを見ることができ、上級のユーザーはtoneのスライダーやfew_shotsのエディターを展開して利用できます。

構造化されたデータは表現力を損なうことがあります。例えば、「あの古い北京の茶屋での、リングや鳥を飾った雰囲気」といった特徴は、フィールドで表現するのが難しいです。私の解決策は、`style_notes`という自由テキストフィールドを残しつつ、その重みを構造化フィールドよりも低くし、補足的なものとして扱うことです。これにより、モデルは構造化された指示を受けつつ、自由な表現の余地も残すことができます。

「few-shot」はどこに保存されるのでしょうか。例えばの対話は長くなることがありますが、MySQLのJSONフィールドに全て保存するとサイズが大きくなりすぎます。短い例は直接データベースに保存し、長いファイル（例えば全ての対話ログなど）はS3に保存します。Elixir内では`few_shot_refs`という参照のみを残し、レンダリング前にエンジンによって一括で取得されます。これは、私がデータガバナンスサービスで行っているS3の事前署名付きアップロードと同じ考え方です。

バージョンとクローン。金丹がどの分身によって引用された場合、そのバージョンを変更することはできません。変更する場合は新しいバージョンを作成する必要があります。古い分身は引き続き古いバージョンを引用します。そうでなければ、「私は変更していないのに、なぜエージェントの性格が変わったのか」という奇妙な問題が発生します。

## 設定からプロンプトへ {#后来}

構造化された後、2つの設定をフィールドごとに比較することができます。また、そのうちの一部を再利用することもできます。以前のレンダリングを再実行する場合は、その時点で使用されていたバージョンを取り出し、ハッシュを使って入力としてエンジンに渡します。後の複数の金丹の融合も、同じ構造を入力として使用しています。

> カバー写真：[karen horton / Flickr](https://www.flickr.com/photos/8790226@N06/3494617614) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
