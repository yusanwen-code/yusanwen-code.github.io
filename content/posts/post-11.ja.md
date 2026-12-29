---
title: "Excelize で100万件の決済照合データをストリーミング出力する"
slug: "post-11"
date: 2024-02-09T10:30:00+08:00
draft: false
image: /images/post-11-cover.jpg
tags: ["Excelize", "ストリーム処理", "性能最適化"]
categories: ["Go"]
description: "Excelize の StreamWriter で決済照合用の明細を100万行出力する。"
---

## エクスポートのたびにメモリ不足

共通決済プラットフォームは、毎月月初に加盟店に請求書を発行します。大規模な加盟店の月間売上は百万行単位に達します。最初のバージョンでは、`excelize.NewFile` + `SetSheetRow`を使って、一行ずつ書き出していました。一度実行すると、メモリが数ギガを消費し、OOMになることがよくありました。運営側は「どうしてまだ生成されていないの？」と催促してきました。

私が行うべきことは、このデータを安定して百万行を処理できるように、メモリの管理が可能で、処理時間が許容範囲内になるように変換することです。選択する際には、私たちは既にxuri/excelizeを使用しています。その`StreamWriter`は、このようなシナリズムに特化して設計されています。実際の問題はデータベースにあるのではなく、全ての処理をストリーム形式に変換する必要があります。

## 読み込み、書き込み、転送をすべてストリーミング化

核心的なアプローチは3つあります：

1. データベースのカーソルを使ったページング読み取りでは、`OFFSET`ではなくIDを使用してページを切り替えます。これにより、深いページングを避けることができます。
2. Excelize StreamWriterは行ごとにデータを書き込み、書き込みが終わったらすぐにディスクに保存します。メモリ内にすべての行を保存する必要はありません。
3. ファイルを書きながら送信する際は、S3/MinIOを使用し、`io.Pipe`を使ってExcelizeの出力を直接SDKのアップロードストリームに接続します。これにより、ローカルディスクに保存されることはありません。

また、goroutineを使って「DBの読み取り」と「Excelの書き込み」をプロデューサー-コンシューマーのパターンに変換します。チャンネルの容量は数千行に抑えられ、自然な背圧が生じます。

## 実装例

StreamWriterの基本的な使い方は以下の通りです。重要なのは、`Flush`を使って処理を終了することです。

```go
f := excelize.NewFile()
defer f.Close()

sw, err := f.NewStreamWriter("Sheet1")
if err != nil {
    return err
}
styleID, _ := f.NewStyle(&excelize.Style{Font: &excelize.Font{Bold: true}})
_ = sw.SetRow("A1", []interface{}{
    excelize.Cell{Value: "订单号", StyleID: styleID},
    excelize.Cell{Value: "交易时间", StyleID: styleID},
    excelize.Cell{Value: "金额", StyleID: styleID},
    excelize.Cell{Value: "手续费", StyleID: styleID},
    excelize.Cell{Value: "状态", StyleID: styleID},
})
```

生産者はIDカラムを使ってページをめくります：

```go
func streamOrders(ctx context.Context, db *gorm.DB, merchantID string, month string,
    ch chan<- []Order) error {
    defer close(ch)
    var lastID int64
    const pageSize = 2000
    for {
        var rows []Order
        err := db.WithContext(ctx).
            Where("merchant_id = ? AND month = ? AND id > ?", merchantID, month, lastID).
            Order("id ASC").Limit(pageSize).Find(&rows).Error
        if err != nil {
            return err
        }
        if len(rows) == 0 {
            return nil
        }
        select {
        case ch <- rows:
        case <-ctx.Done():
            return ctx.Err()
        }
        lastID = rows[len(rows)-1].ID
        if len(rows) < pageSize {
            return nil
        }
    }
}
```

消費者が一団の商品を手に入れたら、`SetRow`を使用して行番号を設定します。行番号は自分で管理する必要があります：

```go
rowIdx := 2
for batch := range ch {
    for _, o := range batch {
        cell := []interface{}{
            o.OutTradeNo,
            o.CreatedAt.Format("2006-01-02 15:04:05"),
            o.Amount.StringFixed(2),
            o.Fee.StringFixed(2),
            o.Status,
        }
        cellRef, _ := excelize.CoordinatesToCellName(1, rowIdx)
        if err := sw.SetRow(cellRef, cell); err != nil {
            return err
        }
        rowIdx++
    }
}
if err := sw.Flush(); err != nil {
    return err
}
```

最も重要なステップは、書きながら S3 への転送を行うことです。`io.Pipe` を使って、Write を Reader に変換します：

```go
pr, pw := io.Pipe()
go func() {
    err := f.Write(pw)
    pw.CloseWithError(err)
}()

_, err = s3Client.PutObject(ctx, &s3.PutObjectInput{
    Bucket: aws.String(bucket),
    Key:    aws.String(key),
    Body:   pr,
})
```

`f.Write(pw)` は、StreamWriterがデータを書き出す際に、Pipeにデータを書き込みます。S3 SDK側では並行して読み取りが行われ、全過程でディスク上に一時的なファイルが生成されません。

## 五つの落とし穴

一つ目はシートの行数制限だ。Excel の上限は1シートあたり1048576行なので、100万行で Sheet2、Sheet3 と新しいシートに移り、その都度ヘッダーを書き直す。切り替え時は古い StreamWriter を Flush してから新しいシート用に NewStreamWriter を呼ぶ。

第二に、時間のフォーマットと数字のフォーマットです。文字列を直接書くのは手間がかからないかもしれませんが、加盟店がそれをExcelで集計する際には問題があります。金額については、数字のフォーマットを加えました：

```go
moneyStyle, _ := f.NewStyle(&excelize.Style{NumFmt: 2}) // 0.00
_ = sw.SetColStyle("C", moneyStyle)
_ = sw.SetColStyle("D", moneyStyle)
```

第三に、GORMのカーソルメモリについてです。たとえページングが2000回行われても、GORMはデフォルトで結果を構造体のスライスにマップします。引用を適切に解放すれば、GCは正常に回収されます。ただし、`rows`の引用をループ外で保持しないように注意してください。そうでなければ、全体のメモリが解放されないことになります。

第四に、Pipeのエラー伝播の問題です。S3のアップロードが失敗した場合、`pr`は最初に閉じられますが、`f.Write(pw)`の側はまだ書き続けています。この状態を`pw.CloseWithError(err)`で認識させる必要があります。そうでなければ、goroutineが漏れ出します。実際には、`context.AfterFunc`を使って対応しています。

第五に、時間とメモリのバランスについてです。4C8GのPodで実験した結果、100万行分のデータをエクスポートする際のメモリ使用量は100MB以下で、処理時間は約40秒でした。もっと速くしたい場合は、各加盟店ごとにシャードを分割して複数のファイルを並行してエクスポートし、その後でそれらを統合することができます。しかし、運用の複雑さが増すため、現在の規模ではそれは必要ありません。

## 改修後の変化

改造後、データのエクスポート時にOOMが発生することはなくなり、運用側もファイルを追跡する必要がなくなりました。振り返ってみると、100万件行のExcelデータをエクスポートする際の鍵は、全てのプロセスをストリーム方式で処理することです。データベースのストリーム読み取り、Excelのストリーム書き込み、オブジェクトストレージのストリーム送信など、どの段階でもメモリ内に溜まると問題が発生します。ExcelizeのStreamWriterは、最も複雑なXMLの分割書き込みを解決しました。アプリケーション層が生産と消費を分離し、背圧を加えることで、安定して運用できるようになりました。

> カバー写真：[NYC Wanderer / Flickr](https://www.flickr.com/photos/10183029@N00/3631902258) · [CC BY-SA 2.0](https://creativecommons.org/licenses/by-sa/2.0/)
