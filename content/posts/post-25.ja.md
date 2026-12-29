---
title: "データガバナンス基盤で原本、PDF 解析、論文メタデータを管理する"
slug: "post-25"
date: 2024-09-15T10:30:00+08:00
draft: false
image: /images/post-25-cover.jpg
tags: ["データガバナンス", "PDF解析", "アーキテクチャ"]
categories: ["データ"]
description: "原本から構造化された論文メタデータを作るまでの処理を追う。"
---

## 形式も容量も品質も異なるファイル

ある科技会社のデータプラットフォームでは、さまざまな種類のデータを処理しています。顧客がアップロードする論文のPDFファイル、学術雑誌のデータパケット、そしてOpenAlexから同期された学術データなどです。目標は一つだけです。それらを検索可能で、分析可能な構造化された資産にまとめることです。

問題は、ファイルの出所が多様で、サイズが大きいことです（単一ファイルで数十MBから数百MBにも及びます）。また、品質もまちまちです。一部のPDFはスキャンされたもので、OCR処理が必要です。また、メタデータが完全に欠如していることもあります。著者の機関の表記方法も様々です。

私はデータガバナンスサービス内で、原始ファイルの入庫から構造化されたメタデータの実現までのプロセスを設計しました。アプローチは複雑ではありません：「ファイルストレージ」「解析」「メタデータ管理」という3つのステップを分離し、各ステップは独立して再試行や交換が可能です。

## 4層のパイプライン

全体を4つの層に分ける：

1. 原本の保存層では S3 の署名付き URL を使って MinIO に直接アップロードする。パスは `raw/{tenant}/{yyyy}/{mm}/{id}.pdf` とし、メタデータは file_objects テーブルに書き込む。
2. 解析層：非同期ワーカーが解析タスクを処理し、ファイルの種類に応じて異なるパーサーにルーティングされます。テキスト形式のPDFはpdfplumberを使用してテキストや章構造を抽出し、スキャンされたファイルはOCRを通じて処理されます。論文のメタデータはGROBIDや正規表現を使用して、ページのタイトル、著者、要約、DOI、参考文献を抽出します。
3. クリーニング層：著者名の標準化、機関の統一化、DOIのチェックによる重複排除。Temporalワークフローの編成を使用する（次の記事ではルールエンジンの詳細について説明します）。
4. メタデータ層：構造化された結果はMySQLに保存され、同時にStarRocksにも同期して分析が行われます。全文検索はElasticsearchで実行されます。

各層間は、タスクテーブルとメッセージキューによって分離されています。元のファイルは決して変更されず、すべての解析結果はfile_idに格納され、問題が発生した場合にはすぐに追跡可能です。

## ファイルオブジェクトと解析処理の振り分け

ファイルがシステム内でのアイデンティティは、以下のように記録されています：

```go
type FileObject struct {
    ID         int64     `gorm:"primaryKey"`
    TenantID   int64
    FileKey    string    // S3 object key
    FileName   string
    Size       int64
    MIMEType   string
    Hash       string    // sha256，用于秒传和去重
    Status     string    // uploaded/parsing/done/failed
    ParsedMeta *string   // JSON，解析出的标题作者等
    CreatedAt  time.Time
}
```

解析タスクの配布は Python Worker端で行われ、MIMEタイプに基づいてルート化されます：

```python
PARSERS = {
    "application/pdf": "pdf",
    "application/epub+xml": "jats",
}

async def dispatch_parse(file_obj: dict):
    parser_type = PARSERS.get(file_obj["mime_type"])
    if parser_type == "pdf":
        meta = await parse_pdf(file_obj["file_key"])
    elif parser_type == "jats":
        meta = parse_jats(file_obj["file_key"])
    else:
        meta = {}
    await update_metadata(file_obj["id"], meta)

async def parse_pdf(key: str) -> dict:
    local = await s3_download_to_tmp(key)
    with pdfplumber.open(local) as pdf:
        first_page = pdf.pages[0].extract_text() or ""
        return {
            "title": extract_title(first_page),
            "authors": extract_authors(first_page),
            "doi": extract_doi(first_page),
            "abstract": extract_abstract(pdf),
            "page_count": len(pdf.pages),
        }
```

## 最も壊れやすい解析工程

pdfplumberは、二重欄のレイアウトや数学公式、上付き・下付きの記号の処理に優れています。GROBIDはCRFモデルに基づいており、効果は良いですが、デプロイが重く、1つのファイルの解析には5〜10秒かかります。私たちの方法は、pdfplumberの粗い解析をデフォルトで行い、重要な顧客の高価値なファイルにはGROBIDの精細な処理を施すことで、両方の長所を活かしています。

スキャンされたファイルは必ずOCR処理が必要ですが、OCRのエラー率が高く、コストもかかります。しかし、省くこともできます。最初のページにテキストがあるかどうかを確認し、テキストがある場合はそのまま解析に進み、ない場合はOCR処理に進めます。そうすることで、本来テキストがあるはずのPDFに計算リソースを無駄にすることはありません。

重複データの除去には、ある程度の妥協が必要です。メタデータの重複除去では、DOIを主キーとしていますが、DOIが欠如したり、誤って記載される可能性があります。DOIがない論文の場合は、タイトル、最初の著者、出版年を使ってSimHashによる近似的な重複除去を行います。閾値はデータに応じて調整されます。

また、2つの基本的なルールがあります。1つ目は、元のファイルは変更不可能であることです。すべてのクリーニングは、コピーを基に新しいバージョンを生成するものであり、問題が発生した場合は、元のデータを汚染することなく、即座に再実行されます。2つ目は、OpenAlexのデータ量が非常に大きいため、全データの同期は非現実的です。そこで、私たちはSeaTunnelを使用して増量同期を行い、update_dateに基づいてデータをバッチ処理し、元のデータベースの帯域を一気に占有することを避けます。

## ルールを追加する場所 {#后来}

原始ファイルを1つ保持し、解析とクリーニングは別々にログを監視し、それぞれ再試行することができます。新しいソースに遭遇した場合は、問題のある部分に規則を追加し、下流側では元の形式で結果を読み取ります。

> カバー写真：[Barta IV / Flickr](https://www.flickr.com/photos/98640399@N08/10030588973) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
