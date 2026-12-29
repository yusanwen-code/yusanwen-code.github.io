---
title: "RAG の文書分割手法と検索結果を比較する"
slug: "post-37"
date: 2025-03-21T10:30:00+08:00
draft: false
image: /images/post-37-cover.jpg
tags: ["RAG", "チャンク分割", "Embedding"]
categories: ["AI"]
description: "固定長、意味単位、文書構造による分割方法を実際の資料で比較する。"
---

## 固定長分割で起きた問題

データセット管理サービスは、多数のPDF/Word形式の学術文書の解析やベクトル化を手がけており、これらはナレッジベースのQ&Aサービスで使用されています。最初の分割方法は、文書をテキスト形式に変換した後、500文字ごとに長さを決めて切り取りするという方法です。

効果が不安定です。表が途中で切れてしまい、段落が中央で分断されてしまい、ページをまたぐ章のタイトルや本文が二つに分かれてしまっています。リコールを行ったときには、とても不快な状況が発生しました：答えは明らかに文書内にありますが、リコール時に表示されませんでした。

その後、私はブロックリンクを再構築しました。いくつかの戦略を比較し、学術PDFや制度関連の文書における効果を確認しました。この記事では、その方法と遭遇した問題点を記録しました。

## 分割処理をインターフェースに切り出す

私たちは、このブロックを `Chunker` というインターフェースに抽象化しました。上層部では、ドキュメントの種類に応じて、異なる実装を選択できます。

```go
type Chunk struct {
    ID       string
    Text     string
    Metadata map[string]any
}

type Chunker interface {
    Split(ctx context.Context, doc *ParsedDoc) ([]Chunk, error)
}
```

`ParsedDoc` は純粋なテキストではなく、解析段階で得られる構造化された結果です。段落、タイトルの階層、表、ページ番号などがそれに該当します。文書の構造を利用できるかどうかは、ここにあります。

3種類のChunkerが到着しました。

第一のタイプは、固定ウィンドウ＋オーバーレイです：

```go
type FixedChunker struct {
    Size    int // 字符数
    Overlap int
}

func (c *FixedChunker) Split(_ context.Context, doc *ParsedDoc) ([]Chunk, error) {
    text := strings.Join(doc.Paragraphs, "\n")
    var chunks []Chunk
    for i := 0; i < len(text); i += c.Size - c.Overlap {
        end := i + c.Size
        if end > len(text) {
            end = len(text)
        }
        chunks = append(chunks, Chunk{Text: text[i:end]})
        if end == len(text) {
            break
        }
    }
    return chunks, nil
}
```

実現するのが最も簡単ですが、純粋なテキスト形式の制度文書にはほぼ対応できません。学術的なPDFファイル内の表については、ほとんど対処できないでしょう。

第二の方法は、再帰的な文字の分割です。区切り文字の優先順位（`\n## `、`\n### `、`\n\n`、`\n`、`。`）に基づいて再帰的に分割し、できるだけ自然な境界に沿って行います。私たちはLangChainの`RecursiveCharacterTextSplitter`のアイデアを参考にして、Go言語でそのバージョンを実装しました。Markdownのタイトル階層を持つ文書に対しては、固定のウィンドウよりも効果が明らかです。

第三の方法は、構造化されたブロック分割であり、これが最終的に学術PDFの主要な戦略となりました。PDFの解析段階で、レイアウトによって識別された各要素には、タイプ（見出し/段落/表）と階層が付けられます。ブロック分割のルールは以下の通りです：

- 各チャンクは、タイトルを起点として、その下の段落、表、サブタイトルの内容をまとめ、最大のトークン数を超えるまで続けられます。
- 表全体は独立したチャンクとして扱われ、本文と混ざり合わない。表の前には、「表 X：タイトル」という行が追加され、文脈を明確にするためのものである。
- chunkメタデータには`title_path`（例："第三章 > 3.2 実験設計"）を記述します。これは、リコールされた後でPromptを生成する際に使用されます。

```go
func (s *StructuredChunker) splitByHeadings(blocks []Block) []Chunk {
    var chunks []Chunk
    var cur *ChunkBuf
    for _, b := range blocks {
        if b.Type == BlockHeading && b.Level <= s.MaxLevel {
            if cur != nil {
                chunks = append(chunks, cur.Build())
            }
            cur = NewChunkBuf(b.Text, b.Level)
            continue
        }
        if b.Type == BlockTable {
            chunks = append(chunks, Chunk{
                Text:     tableToText(b.Table),
                Metadata: map[string]any{"type": "table", "title": b.Table.Title},
            })
            continue
        }
        cur.Append(b.Text)
        if cur.TokenCount() > s.MaxTokens {
            chunks = append(chunks, cur.Build())
            cur = cur.CarryOver()
        }
    }
    if cur != nil {
        chunks = append(chunks, cur.Build())
    }
    return chunks
}
```

エンバイディング段階では、すべてのチャンクを共通のベクトルモデルに統合し、ベクトルデータベースに書き込む際にはメタデータを付加します。検索時にはメタデータを使用してフィルタリングや再順序付けを行います。

## 四つの落とし穴

トークンの推定は、想定するよりも面倒です。最初は文字数に基づいて長さを推定しますが、実際には漢字1つにつき1つ以上のトークンが必要であり、結果として長すぎるデータはエンバイディングのインターフェースによって切り捨られてしまいます。エンバイディングモデルと一致するトークナイザーを使用して長さを制御するようにすると、正しい対応が可能になります。

オーバーラップの値が大きいほど良いというわけではありません。オーバーラップは境界情報の損失を軽減することができますが、代わりに隣接するチャンクが高度に類似してしまい、トップKに収まるものの、新しい情報を提供することはできません。その後、構造化されたチャンク処理では、オーバーラップを0に設定し、タイトルパスによってコンテキストを提供することにしました。固定ウィンドウ戦略では、10％〜15％のオーバーラップが保持されます。

表は別途処理する必要があります。テキストを変換する際に、列をスペースで直接結合すると、意味がまったく崩れます。私たちは一律にMarkdown形式の表に変換し、その前にタイトルを付けます。幅が広い表は、列ごとに複数のサブ表に分けます。「ある指標が特定の条件下での値」といった問題に対しては、この方法が回収率を最も向上させることができます。

また、メタデータもあります。`title_path`、ページ番号、文書IDといったフィールドは、検索後にコンテキストを組み合わせる際に、幻影を明確にし、トレースやハイライトを行うのにも役立ちます。

## 分割方法の選び方 {#后来}

万能なブロックサイズは存在しない。戦略は文書の種類に応じて決まる。構造化された文書には構造情報を優先し、純粋なテキストには再帰的な文字ブロックを使用する。表は別個のブロックとして扱う。データセット管理サービス内では、文書の種類に応じてChunkerを使用し、ブロックの結果とメタデータを一緒にデータベースに格納している。ナレッジベースのQ&Aサービスでは、定長の分割よりも、Q&Aのヒット率が大幅に向上している。

> カバー写真：[duh.denise / Flickr](https://www.flickr.com/photos/36979168@N03/4437143239) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
