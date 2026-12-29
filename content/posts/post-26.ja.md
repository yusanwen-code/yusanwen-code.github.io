---
title: "S3 の署名付き URL で大容量ファイルをアップロードする"
slug: "post-26"
date: 2024-10-01T10:30:00+08:00
draft: false
image: /images/post-26-cover.jpg
tags: ["S3", "署名付きURL", "オブジェクトストレージ"]
categories: ["ストレージ"]
description: "署名付き URL でクライアントから S3 に直接送信し、バックエンドの帯域消費を抑える。"
---

## バックエンドでの中継が限界に

データガバナンスサービスが受け取る論文やデータセットのファイルのサイズは、通常数十MBから数百MBに及びます。初期の段階では、「クライアント → バックエンド → MinIO」という流れでファイルがアップロードされていました。その結果、バックエンドでの帯域幅とメモリの負荷が非常に高かったです。Go言語の`c.FormFile`は、multipart形式のデータを一時的なファイルに書き込むため、コンバーチング処理が発生し、ディスクのI/OやGCの負荷も高まりました。さらに困ったことに、大きなファイルをアップロードしている途中で通信が切断され、最初からやり直さなければならない状況にありました。

結論は明らかです：クライアントは直接ファイルをオブジェクトストレージにPUTします。バックエンドは、アップロードURLの発行やメタ情報の記録のみを担当します。S3互換性のあるプロトコル（私たちはMinIOを使用しています）のプレミアントサイン付きURLが、まさにその役割を果たします。

## クライアントから直接送信し、バックエンドは署名を担当

後端は `POST /files/presign` という API を提供しています。入力パラメータには、ファイル名、サイズ、MIMEタイプ、内容の SHA256 ハッシュ値が含まれます。後端は以下の4つのことを行います：

1. グローバルな file_idとobject keyを生成します（`raw/{tenant}/{yyyy}/{mm}/{file_id}.ext`）。
2. S3 SDKを使用して、15分間有効なPUT形式の署名付きURLを生成します。このURLはContent-Typeを指定する必要があります。
3. file_objects テーブルに status=uploading という状態のレコードを1つ追加します。
4. URLとfile_idをクライアントに返します。

クライアントは、このURLを使って直接MinIOにファイルをPUTします。その後、`POST /files/{id}/complete`というリクエストが送信されます。バックエンドでは、オブジェクトが実際に存在するか、サイズが正しいかを確認し、状態をuploadedに設定した後、解析タスクが実行されます。

100MBを超えるファイルの場合は、マルチパートアップロード（CreateMultipartUpload → 各パートの事前署名 → CompleteMultipartUpload）を利用し、断続再接続機能もサポートされています。

## Presign と Complete

```go
import (
    "context"
    "time"
    "github.com/aws/aws-sdk-go-v2/aws"
    "github.com/aws/aws-sdk-go-v2/service/s3"
)

type PresignReq struct {
    FileName string `json:"file_name"`
    Size     int64  `json:"size"`
    MIMEType string `json:"mime_type"`
    Sha256   string `json:"sha256"`
}

func (h *FileHandler) Presign(c *gin.Context) {
    var req PresignReq
    c.ShouldBindJSON(&req)

    fileID, _ := h.sf.NextID()
    key := buildKey(c.GetInt64("tenant_id"), fileID, req.FileName)

    input := &s3.PutObjectInput{
        Bucket:      aws.String(h.bucket),
        Key:         aws.String(key),
        ContentType: aws.String(req.MIMEType),
        Metadata: map[string]string{
            "sha256":  req.Sha256,
            "file-id": strconv.FormatInt(fileID, 10),
        },
    }

    presignClient := s3.NewPresignClient(h.s3Client,
        func(o *s3.PresignOptions) { o.Expires = 15 * time.Minute })

    resp, err := presignClient.PresignPutObject(c.Request.Context(), input)
    if err != nil {
        c.JSON(500, gin.H{"msg": "presign failed"})
        return
    }

    h.db.Create(&FileObject{
        ID: fileID, TenantID: c.GetInt64("tenant_id"),
        FileKey: key, FileName: req.FileName,
        Size: req.Size, MIMEType: req.MIMEType,
        Hash: req.Sha256, Status: "uploading",
    })

    c.JSON(200, gin.H{
        "file_id":    fileID,
        "upload_url": resp.URL,
        "method":     resp.Method,
        "headers":    resp.SignedHeader,
    })
}
```

完了時はHeadObjectでチェックする：

```go
func (h *FileHandler) Complete(c *gin.Context) {
    id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
    var obj FileObject
    h.db.First(&obj, id)

    out, err := h.s3Client.HeadObject(c.Request.Context(), &s3.HeadObjectInput{
        Bucket: aws.String(h.bucket),
        Key:    aws.String(obj.FileKey),
    })
    if err != nil || *out.ContentLength != obj.Size {
        h.db.Model(&obj).Update("status", "failed")
        c.JSON(400, gin.H{"msg": "upload verify failed"})
        return
    }
    h.db.Model(&obj).Update("status", "uploaded")
    h.publishParseTask(obj.ID)
    c.JSON(200, gin.H{"msg": "ok"})
}
```

## 五つの落とし穴

最も多いのは署名付き URL に紐付く HTTP メソッドやヘッダーをクライアントが変えてしまうことだ。例えば PUT 時にフロントエンドが `Content-Type` を追加し、署名時と値が異なると S3 は SignatureDoesNotMatch を返す。値を厳密に合わせるか、署名時に ContentType を指定せずクライアントに任せる。後者には種類を書き換えられるリスクがある。

二つ目は権限の問題です。プレコンパイルされたURL自体には認証機能がなく、誰でもアクセス可能です。有効期限を15分に設定し、オブジェクトキーには推測できないSnowflake IDを使用することで、エンumerationを防ぎます。

第三に、大容量のファイルのアップロードがあります。単一のファイルをアップロードする場合、500MBのファイルが一度でも切断されれば、再アップロードが必要となり、その体験は非常に悪いです。分割アップロードでは、各ファイルは16MBです。並行処理されるため、単一のファイルが失敗しても、そのファイルのみを再アップロードするだけで済みます。

第四点：HeadObjectのチェックは必須です。クライアントはURLを取得した後、何も送信しないかもしれません。または、送信した途中でcompleteメソッドを呼び出すこともあります。しかし、S3側でオブジェクトが実際に存在し、サイズも正しいことを確認する必要があります。

第五に、MinIOのバージョンがあります。そのプレコンパイルされたv4とAWS S3の動作はほぼ同じですが、一部の旧バージョンではメタデータを含む署名との互換性に問題があります。最新の安定版にアップグレードすれば問題は解決します。

## アップロード後の状態遷移 {#后来}

事前署名のアップロードにより、バックエンドはデータパスから切り離され、署名と検証のみが行われるため、帯域の負荷が大幅に軽減されます。また、クライアントはオブジェクトストレージのスケーリングや断続再送機能を直接利用できます。file_objectsのステートマシンを組み合わせることで、アップロード、検証、解析のプロセスが明確に連携します。大容量ファイルの場合、このモデルは実際に有効だと思います。

> カバー写真：[Aaron Volkening / Flickr](https://www.flickr.com/photos/87297882@N03/52077049549) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
